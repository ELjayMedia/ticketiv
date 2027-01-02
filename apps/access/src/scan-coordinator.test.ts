import { describe, expect, it, vi } from "vitest";

import type { ScannerManifest, ScannerManifestItem } from "@ticketiv/shared";
import { createAccessScannerSessionState } from "./scanner-session";
import {
  ACCESS_PROVISIONAL_ENTRY_MESSAGE,
  buildAccessValidateUrl,
  submitAccessQrScan,
  type AccessSyncClientConfig,
} from "./index";

const BASE_URL = "https://ticketiv.app";
const SCANNED_AT = "2026-07-18T13:00:00.000Z";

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

function manifest(items: ScannerManifestItem[]): ScannerManifest {
  return {
    eventId: "event-1",
    fetchedAt: "2026-07-18T12:55:00.000Z",
    items,
  };
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

describe("Access scan coordinator", () => {
  it("builds the validation endpoint URL from the configured base URL", () => {
    expect(buildAccessValidateUrl("https://ticketiv.app/")).toBe(
      "https://ticketiv.app/api/scanner/validate"
    );
  });

  it("validates a cached ticket with the server while online (TICK-582)", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: "session-1",
      gate: "North",
      manifest: manifest([item()]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockResolvedValue(
      jsonResponse({
        valid: true,
        status: "validated",
        inputMode: "qr",
        message: "Ticket validated",
        orderItemId: "item-1",
      })
    );

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: " TIV-1 ", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "online",
      onlineStatus: 200,
      result: { valid: true, status: "validated", orderItemId: "item-1" },
      offlineScan: null,
      error: null,
    });
    expect(result.result.provisional).toBeUndefined();
    expect(result.state.offlineQueue).toHaveLength(0);
    expect(result.state.localUsedTicketCodes).toContain("TIV-1");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("lets the server refuse a second device holding the same cached ticket", async () => {
    const cached = manifest([item()]);
    const deviceA = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-a",
      sessionId: "session-a",
      manifest: cached,
    });
    const deviceB = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-b",
      sessionId: "session-b",
      manifest: cached,
    });
    let admitted = false;
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockImplementation(async () => {
      if (admitted) {
        return jsonResponse(
          { valid: false, status: "duplicate", inputMode: "qr", message: "Ticket was already scanned" },
          { status: 409 }
        );
      }
      admitted = true;
      return jsonResponse({ valid: true, status: "validated", inputMode: "qr", message: "Ticket validated" });
    });

    const first = await submitAccessQrScan({ baseUrl: BASE_URL, fetch }, deviceA, {
      ticketCode: "TIV-1",
      scannedAt: SCANNED_AT,
    });
    const second = await submitAccessQrScan({ baseUrl: BASE_URL, fetch }, deviceB, {
      ticketCode: "TIV-1",
      scannedAt: SCANNED_AT,
    });

    expect(first.result).toMatchObject({ valid: true, status: "validated" });
    expect(second).toMatchObject({
      source: "online",
      result: { valid: false, status: "duplicate" },
      offlineScan: null,
    });
    expect(second.state.offlineQueue).toHaveLength(0);
  });

  it("honours a refund the server knows about even if the manifest still lists the ticket", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: "session-1",
      manifest: manifest([item()]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockResolvedValue(
      jsonResponse(
        { valid: false, status: "refunded", inputMode: "qr", message: "Ticket has been refunded" },
        { status: 422 }
      )
    );

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "TIV-1", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({ source: "online", result: { valid: false, status: "refunded" } });
    expect(result.state.offlineQueue).toHaveLength(0);
    expect(result.state.localUsedTicketCodes).not.toContain("TIV-1");
  });

  it("falls back to a provisional manifest entry only when the network fails", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: "session-1",
      gate: "North",
      manifest: manifest([item()]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockRejectedValue(new Error("Network request failed"));

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: " TIV-1 ", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "offline_fallback",
      result: {
        valid: true,
        status: "offline",
        provisional: true,
        message: ACCESS_PROVISIONAL_ENTRY_MESSAGE,
        orderItemId: "item-1",
      },
      offlineScan: {
        code: "TIV-1",
        eventId: "event-1",
        deviceId: "device-1",
        sessionId: "session-1",
        gate: "North",
        scannedAt: SCANNED_AT,
      },
      error: { code: "network_error", message: "Network request failed" },
    });
    expect(result.state.offlineQueue).toHaveLength(1);
    expect(result.state.localUsedTicketCodes).toContain("TIV-1");
  });

  it("treats a 5xx from the server or gateway as unreachable", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: "session-1",
      manifest: manifest([item()]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockResolvedValue(
      new Response("<html>Bad gateway</html>", { status: 502 })
    );

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "TIV-1", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "offline_fallback",
      result: { valid: true, status: "offline", provisional: true },
      error: { code: "network_error", message: expect.stringContaining("502") },
    });
  });

  it("falls back when the server does not answer in time", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: "session-1",
      manifest: manifest([item()]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockReturnValue(new Promise<Response>(() => {}));

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "TIV-1", scannedAt: SCANNED_AT, onlineTimeoutMs: 10 }
    );

    expect(result).toMatchObject({
      source: "offline_fallback",
      result: { valid: true, provisional: true },
      error: { code: "network_error" },
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://ticketiv.app/api/scanner/validate",
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it("marks an offline manifest refusal as provisional too", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      manifest: manifest([item({ status: "revoked" })]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockRejectedValue(new Error("offline"));

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "TIV-1", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "offline_fallback",
      result: { valid: false, status: "revoked", provisional: true },
      offlineScan: null,
    });
    expect(result.state.offlineQueue).toHaveLength(0);
  });

  it("falls back to live validation for manifest misses", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: "session-1",
      gate: "North",
      manifest: manifest([item({ ticket_code: "TIV-2" })]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockResolvedValue(
      jsonResponse({
        valid: true,
        status: "validated",
        inputMode: "qr",
        message: "Ticket checked in",
        orderItemId: "item-99",
      })
    );

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "TIV-99", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "online",
      onlineStatus: 200,
      result: { valid: true, status: "validated", orderItemId: "item-99" },
      offlineScan: null,
    });
    expect(result.state.localUsedTicketCodes).toContain("TIV-99");
    expect(fetch).toHaveBeenCalledWith(
      "https://ticketiv.app/api/scanner/validate",
      expect.objectContaining({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: "TIV-99",
          eventId: "event-1",
          deviceId: "device-1",
          sessionId: "session-1",
          gate: "North",
          scannedAt: SCANNED_AT,
        }),
      })
    );
  });

  it("does not queue or mark local use when online validation rejects a code", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: "session-1",
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockResolvedValue(
      jsonResponse(
        {
          valid: false,
          status: "not_found",
          inputMode: "qr",
          message: "Unknown ticket",
        },
        { status: 404 }
      )
    );

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "UNKNOWN", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "online",
      onlineStatus: 404,
      result: { valid: false, status: "not_found" },
      offlineScan: null,
    });
    expect(result.state.localUsedTicketCodes).not.toContain("UNKNOWN");
    expect(result.state.offlineQueue).toHaveLength(0);
  });

  it("returns a local duplicate before retrying a code already used online", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      localUsedTicketCodes: ["TIV-99"],
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>();

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "TIV-99", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "local_duplicate",
      result: { valid: false, status: "duplicate" },
      offlineScan: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never approves or queues an unknown QR when the network goes down", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      sessionId: null,
      gate: "South",
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockRejectedValue(new Error("fetch failed"));

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "UNKNOWN", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "online",
      result: { valid: false, status: "error", message: expect.stringContaining("Cannot verify") },
      offlineScan: null,
      error: { code: "network_error", message: "fetch failed" },
    });
    expect(result.state.offlineQueue).toHaveLength(0);
    expect(result.state.localUsedTicketCodes).not.toContain("UNKNOWN");
  });

  it("does not trust a code missing from an otherwise valid offline manifest", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      manifest: manifest([item({ ticket_code: "KNOWN" })]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockRejectedValue(new Error("offline"));
    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: "OTHER", scannedAt: SCANNED_AT }
    );
    expect(result.result.valid).toBe(false);
    expect(result.state.offlineQueue).toEqual([]);
  });

  it("can return a network error without queueing when requested", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
      manifest: manifest([item({ ticket_code: "TIV-100", order_item_id: "item-100" })]),
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>().mockRejectedValue(new Error("offline"));

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      {
        ticketCode: "TIV-100",
        scannedAt: SCANNED_AT,
        queueOnNetworkError: false,
      }
    );

    expect(result).toMatchObject({
      source: "online",
      result: { valid: false, status: "error", message: expect.stringContaining("Cannot verify") },
      offlineScan: null,
      error: { code: "network_error" },
    });
    expect(result.state.offlineQueue).toHaveLength(0);
  });

  it("rejects empty codes before any network call", async () => {
    const state = createAccessScannerSessionState({
      eventId: "event-1",
      deviceId: "device-1",
    });
    const fetch = vi.fn<AccessSyncClientConfig["fetch"]>();

    const result = await submitAccessQrScan(
      { baseUrl: BASE_URL, fetch },
      state,
      { ticketCode: " ", scannedAt: SCANNED_AT }
    );

    expect(result).toMatchObject({
      source: "invalid_input",
      result: { valid: false, status: "error", message: "No QR code provided" },
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
