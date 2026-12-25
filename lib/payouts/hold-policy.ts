/**
 * TICK-540 payout holds — display and input helpers. The rules themselves
 * live in the database (app.event_payout_hold); this module only labels the
 * result and parses owner input. Client-safe: no server imports.
 *
 * Payable money (20261223100000, owner decision 23 Dec 2026): an event's
 * money is payable only once the settlement wait (4 days, or the owner's
 * per-organiser override) has passed after the event ends, whatever the
 * tier. app.org_payout_holds reports that per event with the sources
 * before_show / settlement_wait / payable / cancelled / unknown_event.
 *
 * The tier and override percentages below (app.event_payout_hold) are still
 * resolved, shown and logged, but no longer release money before the show.
 * Resolution order, first match wins (owner answers, 22 Dec 2026):
 *   cancelled / no-show        → 100%, until the owner resolves it
 *   event has taken place      → 0%
 *   owner event override       → its percentage
 *   owner promoter override    → its percentage
 *   owner tier override        → that tier's percentage
 *   first-time promoter        → 100%
 *   tier from track record     → the tier's percentage (new 100%, middle 60% after 3 shows, top 30% after 10)
 *   nothing configured         → 100%
 */

export type PayoutHoldSource =
  | "cancelled"
  | "event_ended"
  | "first_time"
  | "event_override"
  | "promoter_override"
  | "tier_override"
  | "tier"
  | "default"
  | "unknown_event"
  | "before_show"
  | "settlement_wait"
  | "payable"

const SOURCE_LABELS: Record<PayoutHoldSource, string> = {
  cancelled: "Cancelled or no-show: fully held",
  event_ended: "Show has taken place: released",
  first_time: "First-time promoter: fully held until after the show",
  event_override: "Owner override for this event",
  promoter_override: "Owner override for this promoter",
  tier_override: "Tier set by the owner",
  tier: "Promoter tier",
  default: "Default: fully held until after the show",
  unknown_event: "Event not found: fully held",
  before_show: "Show not over yet: fully held",
  settlement_wait: "Show is over: in the settlement wait",
  payable: "Payable",
}

export function payoutHoldSourceLabel(source: string | null | undefined): string {
  return SOURCE_LABELS[(source ?? "default") as PayoutHoldSource] ?? SOURCE_LABELS.default
}

/** Basis points → "100%", "37.5%". */
export function formatHoldBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return "—"
  const pct = bps / 100
  return `${Number.isInteger(pct) ? pct.toFixed(0) : String(Number(pct.toFixed(2)))}%`
}

/** "40" or "37.5" (0–100, two decimals) → basis points. */
export function percentInputToBps(value: string, label: string): number {
  const trimmed = value.trim()
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed)) {
    throw new Error(`${label} must be a percentage with at most two decimal places`)
  }
  const [whole, fraction = ""] = trimmed.split(".")
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"))
  if (!Number.isInteger(bps) || bps < 0 || bps > 10000) throw new Error(`${label} must be between 0% and 100%`)
  return bps
}

/** "1500" or "1500.50" → cents. */
export function moneyInputToCents(value: string, label: string): number {
  const trimmed = value.trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    throw new Error(`${label} must be a non-negative amount with at most two decimal places`)
  }
  const [whole, fraction = ""] = trimmed.split(".")
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"))
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error(`${label} is outside the supported range`)
  return cents
}

/** Mirror of app.org_payout_holds: the held part of an event's net, rounded up. */
export function heldCents(eventNetCents: number, holdBps: number): number {
  if (eventNetCents <= 0 || holdBps <= 0) return 0
  return Math.ceil((eventNetCents * holdBps) / 10000)
}

/** Settlement wait input: whole days, 0–60. */
export function settlementDaysInput(value: string): number {
  const trimmed = value.trim()
  if (!/^\d{1,2}$/.test(trimmed)) throw new Error("Settlement wait must be a whole number of days")
  const days = Number(trimmed)
  if (days > 60) throw new Error("Settlement wait must be between 0 and 60 days")
  return days
}

export interface BulkRefundOutcome {
  sent: number
  held: number
  failed: number
  heldCents: number
  errors: string[]
}

/** Owner-screen summary of a bulk refund run. */
export function describeBulkRefund(outcome: BulkRefundOutcome): string {
  const parts = [`${outcome.sent} sent`]
  if (outcome.held) parts.push(`${outcome.held} not sent: held money short (listed under refund shortfalls)`)
  if (outcome.failed) parts.push(`${outcome.failed} failed at the provider`)
  return parts.join(" · ")
}
