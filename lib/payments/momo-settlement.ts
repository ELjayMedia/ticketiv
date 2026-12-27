import "server-only"

import * as Sentry from "@sentry/nextjs"

import { completeVerifiedPayment, failPaymentAttempt } from "@/lib/payments"
import { getMomoCollection } from "@/lib/payments/momo"
import { evaluateMomoCollection, evaluateMomoOutcome, momoAmountToCents } from "@/lib/payments/momo-status"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * SOLD_OUT: MoMo collected the money, but the checkout hold had run out and
 * the show had no room left, so no ticket was issued and the payment is held
 * for a refund (TICK-546).
 */
export type MomoSettlementResult = "SUCCESSFUL" | "FAILED" | "PENDING" | "REVIEW" | "SOLD_OUT"

/**
 * Settle one MoMo request-to-pay. Shared by the MTN callback and the buyer's
 * status poll, so both apply the same checks:
 *
 *   1. Re-fetch the collection from MoMo; the callback body is never trusted.
 *   2. On SUCCESSFUL, check that MoMo collected the order's full total, in
 *      SZL, for this order, and that it matches what the attempt asked for.
 *   3. Complete through the idempotent RPC with the amount MoMo reported, so
 *      the database re-checks it against the locked order row.
 *
 * A collection that does not match is never settled. The attempt is closed,
 * the reason is kept on it, and ops are alerted, because money has moved and
 * someone has to refund or reconcile it by hand.
 */
export async function settleMomoCollection(input: {
  orderId: string
  referenceId: string
  via: "callback" | "poll"
}): Promise<MomoSettlementResult> {
  const admin = createAdminClient()

  const { data: attempt, error: attemptError } = await admin
    .from("payment_attempts")
    .select("status, payload")
    .eq("ext_ref", input.referenceId)
    .eq("provider", "momo")
    .eq("order_id", input.orderId)
    .maybeSingle<{ status: string; payload: Record<string, any> | null }>()
  if (attemptError) throw new Error("Unable to load MoMo payment attempt")
  if (!attempt) throw new Error("MoMo payment attempt not found")

  const { data: order, error: orderError } = await admin
    .from("orders")
    .select("id, status, total_cents, currency")
    .eq("id", input.orderId)
    .maybeSingle<{ id: string; status: string; total_cents: number; currency: string }>()
  if (orderError) throw new Error("Unable to load order for MoMo settlement")
  if (!order) throw new Error("Order not found for MoMo settlement")

  if (order.status === "paid") return "SUCCESSFUL"
  // Settled, but the order was closed: the payment is held for refund.
  if (attempt.status === "succeeded") return "SOLD_OUT"
  if (attempt.status === "failed") return "FAILED"

  const collection = await getMomoCollection(input.referenceId)
  const outcome = evaluateMomoOutcome({
    momoStatus: collection.status,
    attemptStatus: attempt.status,
    orderStatus: order.status,
  })

  if (outcome === "already_settled") return "SUCCESSFUL"
  if (outcome === "pending") return "PENDING"
  if (outcome === "failed") {
    await failPaymentAttempt(order.id, "momo", input.referenceId).catch((error) =>
      console.error(`[MoMo] ${input.via} failPaymentAttempt error`, error),
    )
    return "FAILED"
  }

  const attemptAmount = Number(attempt.payload?.amount_cents)
  const decision = evaluateMomoCollection({
    amount: collection.amount,
    currency: collection.currency,
    externalId: collection.externalId,
    orderId: order.id,
    expectedAmountCents: order.total_cents,
    attemptAmountCents: Number.isFinite(attemptAmount) ? attemptAmount : null,
  })

  if (decision !== "proceed") {
    const detail = {
      orderId: order.id,
      referenceId: input.referenceId,
      decision,
      orderTotalCents: order.total_cents,
      momoAmount: collection.amount,
      momoCurrency: collection.currency,
      momoExternalId: collection.externalId,
    }
    console.error("[MoMo] collection does not match the order; not settling", detail)
    Sentry.captureMessage("MoMo collection does not match the order", {
      level: "error",
      tags: { area: "momo-settlement", provider: "momo", decision },
      extra: detail,
    })
    await failPaymentAttempt(order.id, "momo", input.referenceId, {
      ...(attempt.payload ?? {}),
      verification: { decision, momo_amount: collection.amount, momo_currency: collection.currency, momo_external_id: collection.externalId, via: input.via },
    }).catch((error) => console.error("[MoMo] failed to close mismatched attempt", error))
    return "REVIEW"
  }

  try {
    const completion = await completeVerifiedPayment({
      orderId: order.id,
      provider: "momo",
      extPaymentId: input.referenceId,
      providerAmountCents: momoAmountToCents(collection.amount) ?? undefined,
      providerCurrency: "SZL",
      payload: {
        gateway: "momo",
        referenceId: input.referenceId,
        via: input.via,
        financialTransactionId: collection.financialTransactionId,
      },
    })
    if (completion?.heldForRefund) return "SOLD_OUT"
  } catch (error) {
    // A concurrent poll or callback may have completed the order first.
    const { data: latest } = await admin
      .from("orders")
      .select("status")
      .eq("id", order.id)
      .maybeSingle<{ status: string }>()
    if (latest?.status !== "paid") throw error
  }
  return "SUCCESSFUL"
}
