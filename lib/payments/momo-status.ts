// Pure MoMo settlement decision — no DB — mirrors evaluatePaystackWebhookOutcome
// so the collection status flow is unit-testable (TICK-179). The HTTP routes
// supply the actual MoMo status + the persisted attempt/order state.
import type { MomoStatus } from "@/lib/payments/momo"

export type MomoOutcome = "already_settled" | "settled" | "failed" | "pending"

/**
 * Decide what to do with a MoMo collection given the provider status and what
 * we have already persisted. The already-settled short-circuit makes both the
 * client poll and the provider callback idempotent: whichever arrives second is
 * a no-op rather than a double-credit.
 */
export function evaluateMomoOutcome(input: {
  momoStatus: MomoStatus
  attemptStatus: string | null | undefined
  orderStatus: string | null | undefined
}): MomoOutcome {
  if (input.attemptStatus === "succeeded" || input.orderStatus === "paid") return "already_settled"
  if (input.attemptStatus === "failed") return "failed"
  if (input.momoStatus === "SUCCESSFUL") return "settled"
  if (input.momoStatus === "FAILED") return "failed"
  return "pending"
}

export type MomoVerificationDecision = "proceed" | "amount_mismatch" | "currency_mismatch" | "order_mismatch"

/**
 * MoMo amounts are whole Lilangeni sent as strings ("150" or "150.00"). Returns
 * null for anything that is not a clean non-negative number.
 */
export function momoAmountToCents(amount: string | null | undefined): number | null {
  const raw = String(amount ?? "").trim()
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null
  return Math.round(Number(raw) * 100)
}

/**
 * Check that a SUCCESSFUL MoMo collection paid for this order, in full, in
 * SZL, before anything is settled. MoMo's status alone only says that some
 * money moved; it does not say how much, or for which order.
 */
export function evaluateMomoCollection(input: {
  amount: string | null | undefined
  currency: string | null | undefined
  externalId: string | null | undefined
  orderId: string
  expectedAmountCents: number
  attemptAmountCents?: number | null
}): MomoVerificationDecision {
  const externalId = String(input.externalId ?? "").trim()
  if (externalId && externalId !== input.orderId) return "order_mismatch"

  const currency = String(input.currency ?? "").trim().toUpperCase()
  if (currency !== "SZL") return "currency_mismatch"

  const collected = momoAmountToCents(input.amount)
  if (collected == null || collected !== input.expectedAmountCents) return "amount_mismatch"
  if (input.attemptAmountCents != null && collected !== input.attemptAmountCents) return "amount_mismatch"

  return "proceed"
}
