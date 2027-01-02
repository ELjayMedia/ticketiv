import { describe, expect, it } from "vitest"

import {
  SCANNER_MANIFEST_DELTA_OVERLAP_MS,
  buildScannerManifestDelta,
  scannerManifestDeltaLowerBound,
  type ScannerManifestRow,
} from "@/lib/scanner/manifest-rows"

function row(overrides: Partial<ScannerManifestRow> = {}): ScannerManifestRow {
  return {
    id: "item-1",
    ticket_code: "TIV-1",
    ticket_type_id: "type-1",
    status: "issued",
    checked_in_at: null,
    ticket_types: { event_id: "event-1", admission_date_id: null },
    orders: { status: "paid" },
    ...overrides,
  }
}

describe("scanner manifest delta (TICK-581)", () => {
  it("keeps admissible changed rows as upserts", () => {
    const delta = buildScannerManifestDelta([
      row(),
      row({ id: "item-2", ticket_code: "TIV-2", status: "checked_in", checked_in_at: "2026-07-18T12:00:00.000Z" }),
    ])

    expect(delta.removed).toEqual([])
    expect(delta.items).toEqual([
      { ticket_code: "TIV-1", order_item_id: "item-1", ticket_type_id: "type-1", status: "issued", already_checked_in: false },
      { ticket_code: "TIV-2", order_item_id: "item-2", ticket_type_id: "type-1", status: "checked_in", already_checked_in: true },
    ])
  })

  it("tombstones rows that are no longer admissible instead of dropping them silently", () => {
    const delta = buildScannerManifestDelta([
      row({ id: "refunded", ticket_code: "R", status: "refunded" }),
      row({ id: "revoked", ticket_code: "V", status: "revoked" }),
      row({ id: "order-refunded", ticket_code: "O", orders: [{ status: "refunded" }] }),
      row({ id: "order-failed", ticket_code: "F", orders: { status: "failed" } }),
      row({ id: "day-ticket", ticket_code: "D", ticket_types: [{ event_id: "event-1", admission_date_id: "date-1" }] }),
    ])

    expect(delta.items).toEqual([])
    expect(delta.removed).toEqual([
      { order_item_id: "refunded", ticket_code: "R", reason: "refunded" },
      { order_item_id: "revoked", ticket_code: "V", reason: "revoked" },
      { order_item_id: "order-refunded", ticket_code: "O", reason: "not_paid" },
      { order_item_id: "order-failed", ticket_code: "F", reason: "not_paid" },
      { order_item_id: "day-ticket", ticket_code: "D", reason: "online_only" },
    ])
  })

  it("keeps a transferred ticket as a blocked manifest entry, matching the full manifest", () => {
    const delta = buildScannerManifestDelta([row({ status: "transferred" })])
    expect(delta.items).toMatchObject([{ order_item_id: "item-1", status: "transferred" }])
    expect(delta.removed).toEqual([])
  })

  it("ignores duplicate rows", () => {
    const delta = buildScannerManifestDelta([row(), row({ status: "refunded" })])
    expect(delta.items).toHaveLength(1)
    expect(delta.removed).toEqual([])
  })

  it("widens the since cursor by the overlap and rejects non-timestamps", () => {
    const since = "2026-07-18T12:00:00.000Z"
    expect(scannerManifestDeltaLowerBound(since)).toBe(
      new Date(Date.parse(since) - SCANNER_MANIFEST_DELTA_OVERLAP_MS).toISOString(),
    )
    expect(scannerManifestDeltaLowerBound("not-a-date")).toBeNull()
  })
})
