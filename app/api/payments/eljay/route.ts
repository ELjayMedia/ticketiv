import { NextResponse } from "next/server"
import * as Sentry from "@sentry/nextjs"

import { completeVerifiedPayment, failPaymentAttempt } from "@/lib/payments"
import { getEljayCharge, getEljayPaymentsConfig } from "@/lib/payments/eljay-payments"
import {
  eljayChargeSettles,
  isEljayChargeReference,
  isEljayProvider,
  verifyEljaySignature,
} from "@/lib/payments/eljay-payments-core"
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
  const chargeId = String(message.charge_id ?? "")
  if ((type !== "charge.paid" && type !== "charge.failed") || !isEljayChargeReference(chargeId)) {
    // Refund and payout messages are not used by Ticketiv yet; acknowledge them.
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
