/**
 * TICK-540 refund funding. Before a requested refund is sent, the database
 * (public.fn_refund_funding_check) measures it against the promoter's money
 * Ticketiv still holds: that event's funds first, then the promoter's other
 * unpaid balance. The Ticketiv fee on refunded tickets (the "fee gap") is
 * let through and recorded as money the promoter owes, taken from their next
 * payout. If the rest is not covered, the shortfall is recorded in
 * public.payout_shortfalls and the refund is not sent: Ticketiv's own money
 * is never used automatically. Only the owner can release it, explicitly.
 *
 * Client-safe: no server imports.
 */

export interface RefundFundingCheck {
  ok: boolean
  refundId: string
  orgId: string | null
  eventId: string | null
  currency: string
  refundAmountCents: number
  faceValueRemainingCents: number
  promoterFundsCents: number
  /** Owner answer 6: refunded face value beyond the promoter's net on the order; owed by the promoter. */
  feeGapCents: number
  coveredFromEventCents: number
  coveredFromOtherCents: number
  coveredCents: number
  shortfallCents: number
  ownerReleased: boolean
}

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length ? value : null
}

/** Parse the jsonb returned by fn_refund_funding_check. Anything malformed is treated as not ok. */
export function parseRefundFundingCheck(raw: unknown): RefundFundingCheck {
  const row = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const shortfallCents = Math.max(0, num(row.shortfall_cents))
  return {
    ok: row.ok === true,
    refundId: str(row.refund_id) ?? "",
    orgId: str(row.org_id),
    eventId: str(row.event_id),
    currency: str(row.currency) ?? "SZL",
    refundAmountCents: num(row.refund_amount_cents),
    faceValueRemainingCents: num(row.face_value_remaining_cents),
    promoterFundsCents: num(row.promoter_funds_cents),
    feeGapCents: Math.max(0, num(row.fee_gap_cents)),
    coveredFromEventCents: num(row.covered_from_event_cents),
    coveredFromOtherCents: num(row.covered_from_other_cents),
    coveredCents: num(row.covered_cents),
    shortfallCents,
    ownerReleased: row.owner_released === true,
  }
}

function money(cents: number, currency: string): string {
  return `${currency} ${(cents / 100).toLocaleString("en-SZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function describeRefundShortfall(check: RefundFundingCheck): string {
  return (
    `The promoter's funds held by Ticketiv cover ${money(check.coveredCents, check.currency)} of this ` +
    `${money(check.refundAmountCents, check.currency)} refund, leaving a shortfall of ` +
    `${money(check.shortfallCents, check.currency)}. It has been flagged for the owner in Payout holds; ` +
    "the refund was not sent."
  )
}

/** Thrown by initiateRefund when the promoter's held funds do not cover a refund. */
export class RefundFundingShortfallError extends Error {
  readonly check: RefundFundingCheck

  constructor(check: RefundFundingCheck) {
    super(describeRefundShortfall(check))
    this.name = "RefundFundingShortfallError"
    this.check = check
  }
}

export function isRefundFundingShortfallError(error: unknown): error is RefundFundingShortfallError {
  return error instanceof RefundFundingShortfallError || (error as { name?: string } | null)?.name === "RefundFundingShortfallError"
}
