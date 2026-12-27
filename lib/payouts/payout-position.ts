/**
 * TICK-540 payable position of a promoter, as app.org_payout_position
 * returns it (organiser finance summary, super-admin payout queue, owner
 * screen). Since 20261223100000 an event's money becomes payable only once
 * the settlement wait (the owner's per-organiser override, if any) has
 * passed after the event ends. Since 20261227220000 (TICK-564, TICK-556)
 * there is no wait by default: money is payable once the show has ended.
 * Client-safe: no server imports.
 */

export const DEFAULT_SETTLEMENT_HOLD_DAYS = 0

export interface PayoutPosition {
  /** Payable now. */
  availableCents: number
  /** Promoter money Ticketiv holds: net - refunds - committed payouts. */
  capturedAvailableCents: number
  /** Shows not yet over, and cancelled events (refund path). */
  heldUntilEventCents: number
  /** Shows that are over, inside the settlement wait. */
  settlementWaitCents: number
  settlementHoldDays: number
  /** When the next held money becomes payable, if any. */
  nextPayableAt: string | null
}

function cents(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0
}

export function parsePayoutPosition(raw: unknown): PayoutPosition {
  const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const days = Number(row.settlement_hold_days)
  return {
    availableCents: cents(row.available_cents),
    capturedAvailableCents: cents(row.captured_available_cents),
    heldUntilEventCents: cents(row.held_until_event_cents),
    settlementWaitCents: cents(row.settlement_wait_cents),
    settlementHoldDays: Number.isInteger(days) && days >= 0 ? days : DEFAULT_SETTLEMENT_HOLD_DAYS,
    nextPayableAt: typeof row.next_payable_at === "string" ? row.next_payable_at : null,
  }
}

/** admin_payout_settlement_overview → one position per promoter. */
export function parsePayoutPositionOverview(raw: unknown): Map<string, PayoutPosition> {
  const out = new Map<string, PayoutPosition>()
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out
  for (const [orgId, value] of Object.entries(raw as Record<string, unknown>)) {
    out.set(orgId, parsePayoutPosition(value))
  }
  return out
}

/** "Payable once each show has ended" — the rule, in the organiser's words. */
export function settlementRuleCopy(days: number): string {
  if (days === 0) return "Payable once each show has ended"
  return `Payable ${days} day${days === 1 ? "" : "s"} after each show ends`
}
