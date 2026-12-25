// TICK-544 — Ticketiv's side of the n8n back office (AGENCY-143, AGENCY-152).
// n8n asks once a night for yesterday's totals and records them in Perfex as
// one total per rail, with rail fees and refunds as expenses. Fans never leave
// Ticketiv: only sums and counts are returned.
//
// Pure helpers (no server-only imports) so the signature check, the day window
// and the sums are unit tested.

import { createHmac, timingSafeEqual } from "node:crypto"

export const PLATFORM = "ticketiv"
export const PLATFORM_HEADER = "x-connect-platform"
export const TIMESTAMP_HEADER = "x-connect-timestamp"
export const SIGNATURE_HEADER = "x-connect-signature"
export const MAX_SKEW_SECONDS = 300

/** Hex HMAC-SHA256 of `${timestamp}.${payload}`, as n8n's back office flows sign. */
export function signBackoffice(secret: string, timestamp: string, payload: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")
}

export function verifyBackofficeSignature(
  secret: string | undefined,
  timestamp: string | null,
  signature: string | null,
  payload: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || secret.length < 32 || !timestamp || !signature) return false
  if (!/^\d{1,11}$/.test(timestamp)) return false
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) return false
  const hex = signature.replace(/^sha256=/, "")
  if (!/^[0-9a-f]{64}$/.test(hex)) return false
  const expected = Buffer.from(signBackoffice(secret, timestamp, payload), "hex")
  const given = Buffer.from(hex, "hex")
  return given.length === expected.length && timingSafeEqual(given, expected)
}

export function isCalendarDay(value: string | null): value is string {
  return (
    !!value &&
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
  )
}

/** A calendar day in Eswatini (UTC+2 all year, no daylight saving) as a UTC window [from, to). */
export function eswatiniDayWindow(day: string): { from: string; to: string } {
  const start = Date.parse(`${day}T00:00:00+02:00`)
  return { from: new Date(start).toISOString(), to: new Date(start + 86_400_000).toISOString() }
}

/** Rails the n8n intake accepts. */
export type Rail = "momo" | "card" | "paystack" | "bank_transfer" | "cash" | "other"

/** Ticketiv payment provider to back office rail. DeltaPay and anything new go to "other". */
export function railFor(provider: string | null | undefined): Rail {
  switch ((provider ?? "").toLowerCase()) {
    case "momo":
      return "momo"
    case "paystack":
      return "paystack"
    case "cash":
      return "cash"
    case "bank_transfer":
    case "eft":
      return "bank_transfer"
    default:
      return "other"
  }
}

/** A payment counts as money taken on the day even if it was refunded later; refunds are reported separately. */
export const TAKEN_PAYMENT_STATUSES = ["succeeded", "refunded", "chargeback"] as const

export interface TotalsPayment {
  provider: string
  amountCents: number
  currency: string
  /** orders.processor_fee_cents for the payment's order, if any. */
  processorFeeCents: number | null
}

export interface TotalsRefund {
  provider: string
  amountCents: number
  currency: string
}

export interface RailTotals {
  rail: Rail
  gross: number
  count: number
  fees: number
  refunds: number
}

export interface DailyTotals {
  date: string
  currency: "SZL"
  rails: RailTotals[]
  sms_sent: number
  /** Payments or refunds in neither SZL nor ZAR, left out of the sums so nothing is mixed up. */
  other_currency_records: number
}

/**
 * Rand counts one to one as emalangeni: the lilangeni is pegged to the rand, and
 * Paystack collects in ZAR only (Lethu, 25 Dec 2026).
 */
const COUNTED_CURRENCIES: ReadonlySet<string> = new Set(["SZL", "ZAR"])

const toAmount = (cents: number) => Math.round(cents) / 100

export function sumDailyTotals(
  date: string,
  payments: TotalsPayment[],
  refunds: TotalsRefund[],
  smsSent: number,
): DailyTotals {
  const byRail = new Map<Rail, { gross: number; count: number; fees: number; refunds: number }>()
  const bucket = (rail: Rail) => {
    let row = byRail.get(rail)
    if (!row) {
      row = { gross: 0, count: 0, fees: 0, refunds: 0 }
      byRail.set(rail, row)
    }
    return row
  }
  let otherCurrency = 0

  for (const payment of payments) {
    if (!COUNTED_CURRENCIES.has(payment.currency)) {
      otherCurrency += 1
      continue
    }
    const row = bucket(railFor(payment.provider))
    row.gross += Math.max(0, payment.amountCents)
    row.count += 1
    row.fees += Math.max(0, payment.processorFeeCents ?? 0)
  }
  for (const refund of refunds) {
    if (!COUNTED_CURRENCIES.has(refund.currency)) {
      otherCurrency += 1
      continue
    }
    bucket(railFor(refund.provider)).refunds += Math.max(0, refund.amountCents)
  }

  const order: Rail[] = ["momo", "paystack", "card", "bank_transfer", "cash", "other"]
  const rails = order
    .filter((rail) => byRail.has(rail))
    .map((rail) => {
      const row = byRail.get(rail)!
      return { rail, gross: toAmount(row.gross), count: row.count, fees: toAmount(row.fees), refunds: toAmount(row.refunds) }
    })

  return { date, currency: "SZL", rails, sms_sent: Math.max(0, smsSent), other_currency_records: otherCurrency }
}
