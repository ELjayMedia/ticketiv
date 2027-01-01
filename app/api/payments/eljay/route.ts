import { NextResponse } from "next/server"
import * as Sentry from "@sentry/nextjs"

import { completeVerifiedPayment, failPaymentAttempt } from "@/lib/payments"
import { getEljayCharge, getEljayPaymentsConfig, getEljayPayout } from "@/lib/payments/eljay-payments"
import {
  eljayChargeSettles,
  isEljayChargeReference,
  isEljayProvider,
  verifyEljaySignature,
} from "@/lib/payments/eljay-payments-core"
import { applyEljayPayoutUpdate } from "@/lib/payouts/deltapay-payouts"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * TICK-572: signed messages from EljayPayments about Ticketiv's charges.
 * The signature is checked first, then the charge is read back from
 * EljayPayments before anything is settled, so a copied or forged message
 * can't issue tickets. Settlement uses the same completion path as every
 * other provider (fn_complete_order_payment), which is idempotent.
 */
export async function POST(request: Request) {
  const config = getEljayPaymentsConfig()
  if (!config.enabled) {
    return NextResponse.json({ error: "EljayPayments is not switched on" }, { status: 404 })
  }

  const rawBody = await request.text()
  const ok = verifyEljaySignature({
    secret: config.notifySecret,
    timestamp: request.headers.get("x-eljay-timestamp"),
    signature: request.headers.get("x-eljay-signature"),
    rawBody,
  })
  if (!ok) return NextResponse.json({ error: "Invalid signature" }, { status: 401 })

  let message: Record<string, unknown>
  try {
    message = JSON.parse(rawBody) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }

  const type = String(message.type ?? "")
  if (type === "payout.paid" || type === "payout.failed") {
    return handlePayoutMessage(String(message.payout_id ?? ""))
  }
  const chargeId = String(message.charge_id ?? "")
  if ((type !== "charge.paid" && type !== "charge.failed") || !isEljayChargeReference(chargeId)) {
    // Refund messages are not used: Ticketiv's own refund flow tracks them.
    return NextResponse.json({ ok: true, ignored: type || "unknown" })
  }

  const admin = createAdminClient()
  const { data: attempt, error: attemptError } = await admin
    .from("payment_attempts")
    .select("id, order_id, provider, status")
    .eq("ext_ref", chargeId)
    .maybeSingle<{ id: string; order_id: string; provider: string; status: string }>()
  if (attemptError) return NextResponse.json({ error: "Unable to load payment attempt" }, { status: 500 })
  if (!attempt || !isEljayProvider(attempt.provider)) {
    return NextResponse.json({ ok: true, ignored: "unknown_charge" })
  }

  try {
    const { data: order, error: orderError } = await admin
      .from("orders")
      .select("id, total_cents, currency, status")
      .eq("id", attempt.order_id)
      .maybeSingle<{ id: string; total_cents: number; currency: string; status: string }>()
    if (orderError || !order) throw new Error("Order not found for EljayPayments charge")

    const charge = await getEljayCharge(chargeId)

    if (type === "charge.paid") {
      if (!eljayChargeSettles(charge, order)) {
        Sentry.captureMessage("EljayPayments charge does not match its order", {
          level: "error",
          tags: { area: "eljay-payments" },
          extra: { orderId: order.id, chargeId, status: charge.status },
        })
        return NextResponse.json({ ok: true, needs_review: true })
      }
      const result = await completeVerifiedPayment({
        orderId: order.id,
        provider: attempt.provider,
        extPaymentId: chargeId,
        providerAmountCents: charge.amount_minor,
        providerCurrency: charge.currency,
        payload: { source: "eljay_payments", charge_id: chargeId, processor: charge.processor },
      })
      return NextResponse.json({ ok: true, duplicate: result.alreadyCompleted })
    }

    // charge.failed: only when EljayPayments itself says the charge closed unpaid.
    if ((charge.status === "failed" || charge.status === "expired") && attempt.status === "pending") {
      await failPaymentAttempt(order.id, attempt.provider, chargeId)
    }
    return NextResponse.json({ ok: true })
  } catch (error) {
    Sentry.captureException(error, { tags: { area: "eljay-payments" }, extra: { chargeId } })
    // 500 so EljayPayments sends it again later.
    return NextResponse.json({ error: "Unable to process message" }, { status: 500 })
  }
}

/** payout.paid / payout.failed for an organiser payout sent through EljayPayments. */
async function handlePayoutMessage(eljayPayoutId: string) {
  if (!/^po_[0-9a-f]{24}$/.test(eljayPayoutId)) return NextResponse.json({ ok: true, ignored: "bad_payout_id" })
  const admin = createAdminClient()
  const { data: payout, error } = await admin
    .from("payouts")
    .select("id")
    .eq("provider_tracking_id", eljayPayoutId)
    .maybeSingle<{ id: string }>()
  if (error) return NextResponse.json({ error: "Unable to load payout" }, { status: 500 })
  if (!payout) return NextResponse.json({ ok: true, ignored: "unknown_payout" })
  try {
    // Read it back: the message only says which payout to look at.
    const result = await applyEljayPayoutUpdate(payout.id, await getEljayPayout(eljayPayoutId), "callback")
    return NextResponse.json({ ok: true, result })
  } catch (cause) {
    Sentry.captureException(cause, { tags: { area: "eljay-payments" }, extra: { eljayPayoutId } })
    return NextResponse.json({ error: "Unable to process message" }, { status: 500 })
  }
}
