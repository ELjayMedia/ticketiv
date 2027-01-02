import {
  checkedInTicketCodesFromManifest,
  evaluateScannerOfflineManifest,
  type ScannerClientResult,
  type ScannerManifest,
  type ScannerOfflineManifestEvaluation,
  type ScannerOfflineScanPayload,
} from "@ticketiv/shared";

export type AccessScannerAction =
  | ScannerOfflineManifestEvaluation["action"]
  | "invalid_input";

export type AccessScannerSessionState = {
  eventId: string;
  deviceId: string;
  sessionId: string | null;
  gate: string | null;
  manifest: ScannerManifest | null;
  localUsedTicketCodes: string[];
  offlineQueue: ScannerOfflineScanPayload[];
};

export type CreateAccessScannerSessionInput = {
  eventId: string;
  deviceId: string;
  sessionId?: string | null;
  gate?: string | null;
  manifest?: ScannerManifest | null;
  localUsedTicketCodes?: string[];
  offlineQueue?: ScannerOfflineScanPayload[];
};

export type AccessScannerScanInput = {
  ticketCode: string;
  scannedAt: string;
  gate?: string | null;
};

export type AccessScannerScanOutcome = {
  action: AccessScannerAction;
  state: AccessScannerSessionState;
  result: ScannerClientResult | null;
  offlineScan: ScannerOfflineScanPayload | null;
  shouldValidateOnline: boolean;
};

export function createAccessScannerSessionState(
  input: CreateAccessScannerSessionInput
): AccessScannerSessionState {
  return {
    eventId: input.eventId,
    deviceId: input.deviceId,
    sessionId: input.sessionId ?? null,
    gate: normalizeNullable(input.gate),
    manifest: input.manifest ?? null,
    localUsedTicketCodes: uniqueStrings([
      ...(input.localUsedTicketCodes ?? []),
      ...(input.offlineQueue ?? []).map((scan) => scan.code),
      ...(input.manifest ? checkedInTicketCodesFromManifest(input.manifest) : []),
    ]),
    offlineQueue: input.offlineQueue ?? [],
  };
}

export function applyAccessScannerManifest(
  state: AccessScannerSessionState,
  manifest: ScannerManifest
): AccessScannerSessionState {
  return {
    ...state,
    manifest,
    localUsedTicketCodes: uniqueStrings([
      ...state.localUsedTicketCodes,
      ...checkedInTicketCodesFromManifest(manifest),
    ]),
  };
}

export function scanAccessManifestTicket(
  state: AccessScannerSessionState,
  input: AccessScannerScanInput
): AccessScannerScanOutcome {
  const ticketCode = input.ticketCode.trim();
  if (!ticketCode) {
    return {
      action: "invalid_input",
      state,
      result: {
        valid: false,
        status: "error",
        inputMode: "qr",
        message: "No QR code provided",
      },
      offlineScan: null,
      shouldValidateOnline: false,
    };
  }

  const gate = normalizeNullable(input.gate) ?? state.gate;
  const evaluation = evaluateScannerOfflineManifest({
    manifest: state.manifest,
    ticketCode,
    eventId: state.eventId,
    deviceId: state.deviceId,
    sessionId: state.sessionId ?? `offline-${state.deviceId}`,
    scannedAt: input.scannedAt,
    gate,
    locallyUsed: state.localUsedTicketCodes.includes(ticketCode),
  });

  if (evaluation.action === "miss") {
    return {
      action: "miss",
      state,
      result: null,
      offlineScan: null,
      shouldValidateOnline: true,
    };
  }

  if (evaluation.action === "queue") {
    const nextState = {
      ...state,
      offlineQueue: [...state.offlineQueue, evaluation.offlineScan],
      localUsedTicketCodes: uniqueStrings([...state.localUsedTicketCodes, ticketCode]),
    };

    return {
      action: "queue",
      state: nextState,
      result: evaluation.result,
      offlineScan: evaluation.offlineScan,
      shouldValidateOnline: false,
    };
  }

  return {
    action: evaluation.action,
    state,
    result: evaluation.result,
    offlineScan: null,
    shouldValidateOnline: false,
  };
}

export function markAccessOfflineQueueSynced(
  state: AccessScannerSessionState,
  syncedCodes: ReadonlyArray<string>
): AccessScannerSessionState {
  const synced = new Set(syncedCodes.map((code) => code.trim()).filter(Boolean));
  if (synced.size === 0) return state;

  return {
    ...state,
    offlineQueue: state.offlineQueue.filter((scan) => !synced.has(scan.code)),
  };
}

/**
 * Identity of one queued scan. The server derives the scan's idempotent
 * attempt id from the same fields, so two entries with the same key are the
 * same gate admission.
 */
export function accessOfflineScanKey(scan: ScannerOfflineScanPayload): string {
  return [scan.eventId, scan.deviceId ?? "", scan.code.trim(), scan.scannedAt].join("|");
}

/**
 * TICK-583: apply the outcome of an asynchronous scanner operation (a QR scan
 * or a manifest/queue sync) to the latest state instead of writing back the
 * snapshot it started from.
 *
 * - `base` is the state the operation read before awaiting;
 * - `next` is the state the operation returned;
 * - `latest` is the state now, which other operations may have changed.
 *
 * Only what the operation itself changed is replayed: queue entries it added
 * or removed (by scan identity), codes it marked as used, and the manifest if
 * it replaced it. A scan that lands during a sync is kept, and a scan the sync
 * acknowledged is not resurrected, whichever finishes first.
 */
export function reconcileAccessScannerState(
  base: AccessScannerSessionState,
  latest: AccessScannerSessionState | null,
  next: AccessScannerSessionState
): AccessScannerSessionState | null {
  // The session ended, or another session replaced it, while the operation
  // was in flight: its result belongs to nobody now.
  if (!latest || !isSameScannerSession(base, latest)) return latest;
  if (next === base) return latest;

  const baseKeys = new Set(base.offlineQueue.map(accessOfflineScanKey));
  const nextKeys = new Set(next.offlineQueue.map(accessOfflineScanKey));
  const removedKeys = new Set(Array.from(baseKeys).filter((key) => !nextKeys.has(key)));

  const offlineQueue = latest.offlineQueue.filter(
    (scan) => !removedKeys.has(accessOfflineScanKey(scan))
  );
  const queuedKeys = new Set(offlineQueue.map(accessOfflineScanKey));
  for (const scan of next.offlineQueue) {
    const key = accessOfflineScanKey(scan);
    if (baseKeys.has(key) || queuedKeys.has(key)) continue;
    offlineQueue.push(scan);
    queuedKeys.add(key);
  }

  return {
    ...latest,
    manifest: next.manifest !== base.manifest ? next.manifest : latest.manifest,
    localUsedTicketCodes: uniqueStrings([
      ...latest.localUsedTicketCodes,
      ...next.localUsedTicketCodes,
    ]),
    offlineQueue,
  };
}

function isSameScannerSession(
  left: AccessScannerSessionState,
  right: AccessScannerSessionState
): boolean {
  return (
    left.eventId === right.eventId &&
    left.deviceId === right.deviceId &&
    left.sessionId === right.sessionId
  );
}

function normalizeNullable(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}
