import {
  scannerResultFromPayload,
  type ScannerClientResult,
  type ScannerOfflineScanPayload,
} from "@ticketiv/shared";
import {
  scanAccessManifestTicket,
  type AccessScannerScanOutcome,
  type AccessScannerSessionState,
} from "./scanner-session";
import type { AccessSyncClientConfig } from "./sync";

export type AccessQrScanSource =
  | "manifest"
  | "local_duplicate"
  | "online"
  | "offline_fallback"
  | "invalid_input";

export type AccessQrScanErrorCode =
  | "network_error"
  | "validate_invalid";

export type AccessQrScanError = {
  code: AccessQrScanErrorCode;
  message: string;
  status?: number;
};

export type AccessQrScanInput = {
  ticketCode: string;
  scannedAt?: string;
  gate?: string | null;
  /**
   * When the server cannot be reached, fall back to the offline manifest
   * (provisional entry, queued for sync). Defaults to true; pass false to
   * surface the network error without admitting anyone.
   */
  queueOnNetworkError?: boolean;
  /** How long to wait for the server before treating it as unreachable. */
  onlineTimeoutMs?: number;
};

export type AccessQrScanResult = {
  source: AccessQrScanSource;
  state: AccessScannerSessionState;
  result: ScannerClientResult;
  offlineScan: ScannerOfflineScanPayload | null;
  localOutcome: AccessScannerScanOutcome | null;
  onlineStatus: number | null;
  error: AccessQrScanError | null;
};

export const ACCESS_ONLINE_VALIDATE_TIMEOUT_MS = 5_000;

export const ACCESS_PROVISIONAL_ENTRY_MESSAGE =
  "Offline check only: provisional entry from this device's ticket list. It will be confirmed when the scanner reconnects.";

/**
 * TICK-582: while the device is online the server's atomic scan RPC decides
 * entry, so two gates holding the same cached ticket cannot both admit it,
 * and a refund or revocation since the last manifest refresh is honoured.
 * The offline manifest is consulted only when the server cannot be reached,
 * and a manifest admission is then marked provisional and queued for sync.
 */
export async function submitAccessQrScan(
  config: AccessSyncClientConfig,
  state: AccessScannerSessionState,
  input: AccessQrScanInput
): Promise<AccessQrScanResult> {
  const ticketCode = input.ticketCode.trim();
  const scannedAt = input.scannedAt ?? new Date().toISOString();

  if (!ticketCode) {
    const localOutcome = scanAccessManifestTicket(state, { ticketCode, scannedAt, gate: input.gate });
    return {
      source: "invalid_input",
      state: localOutcome.state,
      result: localOutcome.result ?? {
        valid: false,
        status: "error",
        inputMode: "qr",
        message: "No QR code provided",
      },
      offlineScan: null,
      localOutcome,
      onlineStatus: null,
      error: null,
    };
  }

  // This device already admitted the code (possibly offline, still queued).
  // The server may not know yet, so never ask it to admit the code again.
  if (isTicketCodeLocallyUsed(state, ticketCode)) {
    return {
      source: "local_duplicate",
      state,
      result: duplicateScannerResult(),
      offlineScan: null,
      localOutcome: null,
      onlineStatus: null,
      error: null,
    };
  }

  try {
    const response = await fetchWithTimeout(
      config,
      buildAccessValidateUrl(config.baseUrl),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: ticketCode,
          eventId: state.eventId,
          deviceId: state.deviceId,
          sessionId: state.sessionId,
          gate: normalizeNullable(input.gate) ?? state.gate,
          scannedAt,
        }),
      },
      input.onlineTimeoutMs ?? ACCESS_ONLINE_VALIDATE_TIMEOUT_MS
    );

    // The validate route answers every processed scan with a 2xx/4xx. A 5xx
    // means the scan was not processed (server or gateway down, tunnel
    // unreachable), so treat it like a failed network call.
    if (response.status >= 500) {
      throw new Error(`Scanner server unavailable (HTTP ${response.status})`);
    }

    const body = await readJson(response);

    if (!isRecord(body)) {
      return {
        source: "online",
        state,
        result: {
          valid: false,
          status: "error",
          inputMode: "qr",
          message: "Scanner validation response was invalid",
        },
        offlineScan: null,
        localOutcome: null,
        onlineStatus: response.status,
        error: {
          code: "validate_invalid",
          message: "Scanner validation response was invalid",
          status: response.status,
        },
      };
    }

    const result = scannerResultFromPayload(body, response.ok, "qr");
    return {
      source: "online",
      state: result.valid ? markTicketCodeLocallyUsed(state, ticketCode) : state,
      result,
      offlineScan: null,
      localOutcome: null,
      onlineStatus: response.status,
      error: null,
    };
  } catch (error) {
    return offlineFallback(state, input, ticketCode, scannedAt, {
      code: "network_error",
      message: error instanceof Error ? error.message : "Network unavailable",
    });
  }
}

function offlineFallback(
  state: AccessScannerSessionState,
  input: AccessQrScanInput,
  ticketCode: string,
  scannedAt: string,
  error: AccessQrScanError
): AccessQrScanResult {
  const localOutcome =
    input.queueOnNetworkError === false
      ? null
      : scanAccessManifestTicket(state, { ticketCode, scannedAt, gate: input.gate });

  if (localOutcome?.result) {
    const queued = localOutcome.action === "queue";
    return {
      source: "offline_fallback",
      state: localOutcome.state,
      result: queued
        ? {
            ...localOutcome.result,
            status: "offline",
            provisional: true,
            message: ACCESS_PROVISIONAL_ENTRY_MESSAGE,
          }
        : { ...localOutcome.result, provisional: true },
      offlineScan: localOutcome.offlineScan,
      localOutcome,
      onlineStatus: null,
      error,
    };
  }

  // A manifest miss is NOT proof of a valid ticket. In particular, a camera
  // must never approve an arbitrary QR merely because connectivity dropped.
  // Only a positive, event-matched offline manifest evaluation may queue
  // entry. An unknown code needs live verification or staff intervention.
  return {
    source: "online",
    state,
    result: {
      valid: false,
      status: "error",
      inputMode: "qr",
      message: "Cannot verify this ticket offline. Reconnect or ask the gate supervisor.",
    },
    offlineScan: null,
    localOutcome,
    onlineStatus: null,
    error,
  };
}

async function fetchWithTimeout(
  config: AccessSyncClientConfig,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new Error("Scanner server did not answer in time"));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      config.fetch(url, controller ? { ...init, signal: controller.signal } : init),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function buildAccessValidateUrl(baseUrl: string): string {
  return new URL("/api/scanner/validate", normalizedBaseUrl(baseUrl)).toString();
}

function duplicateScannerResult(): ScannerClientResult {
  return {
    valid: false,
    status: "duplicate",
    inputMode: "qr",
    message: "Already used",
  };
}

function markTicketCodeLocallyUsed(
  state: AccessScannerSessionState,
  ticketCode: string
): AccessScannerSessionState {
  if (!ticketCode) return state;
  if (isTicketCodeLocallyUsed(state, ticketCode)) return state;
  return {
    ...state,
    localUsedTicketCodes: [...state.localUsedTicketCodes, ticketCode],
  };
}

function isTicketCodeLocallyUsed(
  state: AccessScannerSessionState,
  ticketCode: string
): boolean {
  return state.localUsedTicketCodes.some((code) => code === ticketCode);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeNullable(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function normalizedBaseUrl(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}
