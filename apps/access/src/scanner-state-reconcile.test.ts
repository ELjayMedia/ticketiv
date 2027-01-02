import { describe, expect, it, vi } from "vitest";

import type {
  ScannerManifest,
  ScannerManifestItem,
  ScannerOfflineScanPayload,
} from "@ticketiv/shared";
import { createAccessAppShellState } from "./app-shell";
import {
  parseAccessAppStateSnapshot,
  serializeAccessAppState,
} from "./persistence";
import { submitAccessQrScan } from "./scan-coordinator";
import {
  accessOfflineScanKey,
  createAccessScannerSessionState,
  reconcileAccessScannerState,
  type AccessScannerSessionState,
} from "./scanner-session";
import { syncAccessScannerSession, type AccessSyncFetch } from "./sync";

// TICK-583: a QR scan and a manifest/queue sync both await the network. Each
// must apply only its own changes to the latest scanner state, in either
// completion order, so no queued admission is lost and no acknowledged one
// comes back.

const BASE_URL = "https://ticketiv.app";

function item(overrides: Partial<ScannerManifestItem> = {}): ScannerManifestItem {
  return {
    ticket_code: "TIV-1",
    order_item_id: "item-1",
    ticket_type_id: "type-1",
    status: "issued",
    already_checked_in: false,
    ...overrides,
  };
}

function manifest(items: ScannerManifestItem[], fetchedAt = "2026-07-18T12:20:00.000Z"): ScannerManifest {
  return { eventId: "event-1", fetchedAt, items };
}

function queued(code: string, scannedAt: string): ScannerOfflineScanPayload {
  return {
    code,
    eventId: "event-1",
    deviceId: "device-1",
    sessionId: "session-1",
    scannedAt,
    gate: null,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

/** State before either operation: TIV-1 was admitted offline and is queued. */
function startingState(): AccessScannerSessionState {
  return createAccessScannerSessionState({
    eventId: "event-1",
    deviceId: "device-1",
    sessionId: "session-1",
    manifest: manifest([
      item(),
      item({ ticket_code: "TIV-2", order_item_id: "item-2" }),
    ]),
    offlineQueue: [queued("TIV-1", "2026-07-18T12:21:00.000Z")],
  });
}

const deltaBody = {
  ...manifest([item({ ticket_code: "TIV-3", order_item_id: "item-3" })], "2026-07-18T12:30:00.000Z"),
  removed: [],
};
const syncBody = { inserted: 1, results: [{ code: "TIV-1", outcome: "validated", idempotent: false }] };

function queueCodes(state: AccessScannerSessionState | null) {
  return state?.offlineQueue.map((scan) => scan.code) ?? [];
}

function expectBothOperationsKept(state: AccessScannerSessionState | null) {
  // The sync acknowledged TIV-1; the scan during the sync queued TIV-2.
  expect(queueCodes(state)).toEqual(["TIV-2"]);
  expect(state?.localUsedTicketCodes).toEqual(expect.arrayContaining(["TIV-1", "TIV-2"]));
  // The sync's manifest refresh landed.
  expect(state?.manifest?.fetchedAt).toBe("2026-07-18T12:30:00.000Z");
  expect(state?.manifest?.items.map((entry) => entry.ticket_code)).toEqual(["TIV-1", "TIV-2", "TIV-3"]);
}

describe("Access scanner state reconcile (TICK-583)", () => {
  it("keeps a scan that lands while a sync is in flight (sync finishes last)", async () => {
    const base = startingState();
    const manifestResponse = deferred<Response>();
    const fetch = vi.fn<AccessSyncFetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/scanner/manifest")) return manifestResponse.promise;
      if (url.includes("/api/scanner/sync")) return jsonResponse(syncBody);
      throw new Error("Network request failed"); // validate: gate is offline
    });
    const config = { baseUrl: BASE_URL, fetch };

    let latest: AccessScannerSessionState | null = base;
    const sync = syncAccessScannerSession(config, base);

    const scan = await submitAccessQrScan(config, base, {
      ticketCode: "TIV-2",
      scannedAt: "2026-07-18T12:29:00.000Z",
    });
    expect(scan.result).toMatchObject({ valid: true, provisional: true });
    latest = reconcileAccessScannerState(base, latest, scan.state);

    manifestResponse.resolve(jsonResponse(deltaBody));
    const synced = await sync;
    // The sync's own snapshot never saw TIV-2.
    expect(queueCodes(synced.state)).toEqual([]);
    latest = reconcileAccessScannerState(base, latest, synced.state);

    expectBothOperationsKept(latest);
  });

  it("does not resurrect an acknowledged scan when the scan finishes last", async () => {
    const base = startingState();
    const validateResponse = deferred<Response>();
    const fetch = vi.fn<AccessSyncFetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/scanner/manifest")) return jsonResponse(deltaBody);
      if (url.includes("/api/scanner/sync")) return jsonResponse(syncBody);
      return validateResponse.promise;
    });
    const config = { baseUrl: BASE_URL, fetch };

    let latest: AccessScannerSessionState | null = base;
    const scan = submitAccessQrScan(config, base, {
      ticketCode: "TIV-2",
      scannedAt: "2026-07-18T12:29:00.000Z",
    });

    const synced = await syncAccessScannerSession(config, base);
    latest = reconcileAccessScannerState(base, latest, synced.state);
    expect(queueCodes(latest)).toEqual([]);

    validateResponse.reject(new Error("Network request failed"));
    const scanned = await scan;
    // The scan's own snapshot still holds TIV-1.
    expect(queueCodes(scanned.state)).toEqual(["TIV-1", "TIV-2"]);
    latest = reconcileAccessScannerState(base, latest, scanned.state);

    expectBothOperationsKept(latest);
  });

  it("keeps the reconciled queue across an app restart", async () => {
    const base = startingState();
    const scanState: AccessScannerSessionState = {
      ...base,
      offlineQueue: [...base.offlineQueue, queued("TIV-2", "2026-07-18T12:29:00.000Z")],
      localUsedTicketCodes: [...base.localUsedTicketCodes, "TIV-2"],
    };
    const syncState: AccessScannerSessionState = { ...base, offlineQueue: [] };

    const merged = reconcileAccessScannerState(
      base,
      reconcileAccessScannerState(base, base, syncState),
      scanState
    );
    const restored = parseAccessAppStateSnapshot(
      serializeAccessAppState(createAccessAppShellState({ activeRoute: "scanner", scanner: merged }))
    );

    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(queueCodes(restored.state.scanner)).toEqual(["TIV-2"]);
      expect(restored.state.scanner?.localUsedTicketCodes).toEqual(
        expect.arrayContaining(["TIV-1", "TIV-2"])
      );
    }
  });

  it("identifies queued scans by device, event, code and scan time", () => {
    const first = queued("TIV-1", "2026-07-18T12:21:00.000Z");
    expect(accessOfflineScanKey(first)).toBe(accessOfflineScanKey({ ...first, code: " TIV-1 " }));
    expect(accessOfflineScanKey(first)).not.toBe(
      accessOfflineScanKey({ ...first, scannedAt: "2026-07-18T12:22:00.000Z" })
    );
  });

  it("does not add a scan twice when the same result is applied again", () => {
    const base = startingState();
    const next: AccessScannerSessionState = {
      ...base,
      offlineQueue: [...base.offlineQueue, queued("TIV-2", "2026-07-18T12:29:00.000Z")],
    };

    const once = reconcileAccessScannerState(base, base, next);
    const twice = reconcileAccessScannerState(base, once, next);

    expect(queueCodes(twice)).toEqual(["TIV-1", "TIV-2"]);
  });

  it("drops a late result after the session ended or was replaced", () => {
    const base = startingState();
    const next: AccessScannerSessionState = {
      ...base,
      offlineQueue: [...base.offlineQueue, queued("TIV-2", "2026-07-18T12:29:00.000Z")],
    };
    const replacement = createAccessScannerSessionState({
      eventId: "event-2",
      deviceId: "device-1",
      sessionId: "session-2",
    });

    expect(reconcileAccessScannerState(base, null, next)).toBeNull();
    expect(reconcileAccessScannerState(base, replacement, next)).toBe(replacement);
  });
});
