import type {
  ScannerManifestItem,
  ScannerManifestRemoval,
} from "@ticketiv/shared"

/**
 * Pure helpers for the scanner manifest route (TICK-581). Kept free of
 * Supabase and "server-only" so the delta rules can be unit-tested.
 */

/** Columns both manifest loaders select from `order_items`. */
export const SCANNER_MANIFEST_SELECT =
  "id, ticket_code, ticket_type_id, status, checked_in_at, ticket_types!inner(event_id, admission_date_id), orders!inner(status)"

/**
 * A delta asks for rows changed at or after `since - overlap`. Re-sending a
 * few rows is harmless (upserts and tombstones are idempotent); missing one
 * because the app server's clock and the database's `now()` disagree is not.
 */
export const SCANNER_MANIFEST_DELTA_OVERLAP_MS = 2 * 60 * 1000

type Embedded<T> = T | T[] | null | undefined

export type ScannerManifestRow = {
  id: string
  ticket_code: string
  ticket_type_id: string
  status: string
  checked_in_at: string | null
  ticket_types: Embedded<{ event_id?: string | null; admission_date_id?: string | null }>
  orders: Embedded<{ status?: string | null }>
}

export type ScannerManifestDelta = {
  items: ScannerManifestItem[]
  removed: ScannerManifestRemoval[]
}

function one<T>(value: Embedded<T>): T | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value ?? null
}

export function scannerManifestItemFromRow(row: ScannerManifestRow): ScannerManifestItem {
  return {
    ticket_code: row.ticket_code,
    order_item_id: row.id,
    ticket_type_id: row.ticket_type_id,
    status: row.status as ScannerManifestItem["status"],
    already_checked_in: Boolean(row.checked_in_at) || row.status === "checked_in",
  }
}

/**
 * Why a row may not sit in an offline manifest, or null when it may. Mirrors
 * the full-manifest filters: paid order, not revoked/refunded, and not a
 * day-specific ticket type (those always need the online session check).
 */
export function scannerManifestExclusionReason(
  row: ScannerManifestRow,
): ScannerManifestRemoval["reason"] | null {
  if (row.status === "revoked") return "revoked"
  if (row.status === "refunded") return "refunded"
  if (one(row.orders)?.status !== "paid") return "not_paid"
  if (one(row.ticket_types)?.admission_date_id) return "online_only"
  return null
}

/**
 * Split rows that changed since the client's last refresh into upserts and
 * tombstones. Before TICK-581 the delta dropped ineligible rows silently, so a
 * device kept a ticket that had been refunded or revoked after it cached it.
 */
export function buildScannerManifestDelta(rows: ScannerManifestRow[]): ScannerManifestDelta {
  const items: ScannerManifestItem[] = []
  const removed: ScannerManifestRemoval[] = []
  const seen = new Set<string>()

  for (const row of rows) {
    if (!row?.id || seen.has(row.id)) continue
    seen.add(row.id)

    const reason = scannerManifestExclusionReason(row)
    if (reason) {
      removed.push({ order_item_id: row.id, ticket_code: row.ticket_code ?? null, reason })
    } else {
      items.push(scannerManifestItemFromRow(row))
    }
  }

  return { items, removed }
}

/** `since` minus the overlap, or null when `since` is not a timestamp. */
export function scannerManifestDeltaLowerBound(since: string): string | null {
  const time = Date.parse(since)
  if (!Number.isFinite(time)) return null
  return new Date(time - SCANNER_MANIFEST_DELTA_OVERLAP_MS).toISOString()
}
