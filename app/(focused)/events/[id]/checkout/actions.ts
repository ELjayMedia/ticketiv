"use server"

import { cookies } from "next/headers"

import { parseCheckoutItems } from "@/lib/checkout/parse-items"
import { createOrder } from "@/lib/orders"
import { rateLimit } from "@/lib/rate-limit"
import { createPaymentAttempt, type PaymentProvider } from "@/lib/payments"
import { paymentProvider, phoneApprovalPath } from "@/lib/payments/providers/catalog"
import {
  assertPaymentProviderAvailableForEvent,
  getEffectivePaymentProvidersForEvent,
  type CheckoutPaymentProvider,
} from "@/lib/payments/availability"
import {
  createPaymentChannelUnavailableError,
  reportPaymentChannelUnavailable,
} from "@/lib/payments/errors"
import { createAdminClient } from "@/lib/supabase/admin"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { ensureCheckoutIdentity } from "@/lib/auth/checkout-identity"
import { APP_URL } from "@/lib/env"
import { assertEventTransactionsOpen } from "@/lib/events/lifecycle-server"
import { BUYER_CONTACT_ERROR, checkBuyerContact } from "@/lib/checkout/contact"
import { isPhoneTicketDeliveryAvailable } from "@/lib/notifications/phone-delivery"
import { recordMarketingConsent } from "@/lib/checkout/marketing-consent"

const PAYMENT_PROVIDER_COOKIE = "ticketiv_payment_provider"

export interface StartCheckoutInput {
  eventId: string
  items: Array<{ ticketTypeId: string; quantity: number }>
  /** Email, cellphone or both: at least one is needed to deliver the tickets. */
  buyerEmail: string
  buyerPhone?: string
  /** Optional promo code applied to the new order before payment starts. */
  promoCode?: string | null
  provider?: PaymentProvider
  /** The unticked "send me news about events" box was ticked. */
  marketingOptIn?: boolean
}

export interface PromoApplyResult {
  applied: boolean
  label?: string
  adjustmentCents?: number
  reason?: string
}

export type StartCheckoutResult =
  | {
      ok: true
      orderId: string
      checkoutUrl: string | null
      provider: CheckoutPaymentProvider
      promo: PromoApplyResult | null
    }
  | { ok: false; error: string }

export async function startCheckoutAction(input: StartCheckoutInput): Promise<StartCheckoutResult> {
  // Guest checkout: mint an anonymous Supabase user when there's no session
  // so orders.buyer_id always references a real auth.uid() and RLS holds.
  // Authenticated buyers fall through unchanged.
  const identity = await ensureCheckoutIdentity()
  if (!identity) return { ok: false, error: "Sign-in is unavailable right now. Please try again." }

  // Email, phone or both. Signed-in buyers fall back to their account email
  // only when they typed neither, so a phone-only choice is respected.
  const typedEmail = (input.buyerEmail ?? "").trim()
  const typedPhone = (input.buyerPhone ?? "").trim()
  const contactEmail = typedEmail || (typedPhone ? "" : identity.email ?? "")
  const phoneDelivery = await isPhoneTicketDeliveryAvailable()
  const contact = checkBuyerContact({ email: contactEmail, phone: typedPhone, phoneDelivery })
  if (!contact.ok) return { ok: false, error: BUYER_CONTACT_ERROR[contact.reason] }

  // Server actions are public POST endpoints: validate the selection as
  // strictly as the checkout APIs do rather than trusting the client cart.
  const parsed = parseCheckoutItems((input.items ?? []).filter((i) => i && i.quantity !== 0), "ticketTypeId")
  if (!parsed.ok) return { ok: false, error: `${parsed.error}.` }
  const items = parsed.items

  // Each pending order holds inventory until it expires; cap how fast one
  // buyer can create them.
  const rl = await rateLimit("orders:create", `u:${identity.userId}`, 10, 60, { failClosed: true })
  if (!rl.allowed) return { ok: false, error: "Too many checkout attempts. Please wait a minute and try again." }

  const promoCode = input.promoCode?.trim() || null

  try {
    await assertEventTransactionsOpen(input.eventId)
    // The UI bridge writes the buyer's selection to a short-lived first-party
    // cookie. Explicit callers can still pass provider directly. Either way the
    // requested key is revalidated against the event lock and current platform
    // operational state before an order or provider attempt is created.
    const cookieStore = await cookies()
    const cookieProvider = cookieStore.get(PAYMENT_PROVIDER_COOKIE)?.value ?? null
    const ticketTypeIds = items.map((item) => item.ticketTypeId)
    const effectiveProviders = await getEffectivePaymentProvidersForEvent(input.eventId, ticketTypeIds)

    if (effectiveProviders.length === 0) {
      const unavailable = createPaymentChannelUnavailableError("no_matching_route", {
        eventId: input.eventId,
        requestedProvider: input.provider ?? cookieProvider,
      })
      reportPaymentChannelUnavailable(unavailable)
      return {
        ok: false,
        error:
          items.length > 1
            ? "These tickets can't be paid for together. Buy them in separate orders."
            : unavailable.message,
      }
    }

    // A cookie can be stale after moving between events. Only preserve it when
    // it is effective for this event; an explicit provider remains strict and
    // is rejected rather than silently switched.
    const cookieSelection = effectiveProviders.find((provider) => provider === cookieProvider)
    const requestedProvider = input.provider ?? cookieSelection ?? effectiveProviders[0]
    const provider = await assertPaymentProviderAvailableForEvent(input.eventId, requestedProvider, ticketTypeIds)
    // Card checkout (Paystack) can't start without an email: stop before an
    // order holds inventory rather than failing at the payment step.
    if (paymentProvider(provider).requiresBuyerEmail && !contact.email) {
      return { ok: false, error: BUYER_CONTACT_ERROR.email_required }
    }

    const order = await createOrder({
      eventId: input.eventId,
      purchaserId: identity.userId,
      purchaserEmail: contact.email,
      purchaserPhone: contact.phone,
      items,
    })
    if (input.marketingOptIn === true) await recordMarketingConsent(order.order.id, "checkout")

    // Apply the promo code (if any) BEFORE the payment attempt so the
    // payment provider charges the discounted total. If application fails
    // we report it but still proceed with the un-discounted order — the
    // buyer can choose to abandon and retry with a corrected code.
    let promo: PromoApplyResult | null = null
    if (promoCode) {
      promo = await runApplyPromoCode(order.order.id, promoCode, identity.userId)
    }

    // Phone-approval rails (MoMo) need the buyer's number, which is collected
    // on that provider's approval screen. Do not create a placeholder/fake
    // provider attempt here; the approval screen creates the real request and
    // attempt (/api/payments/momo/create for MoMo).
    if (paymentProvider(provider).handoff === "phone_approval") {
      return {
        ok: true,
        orderId: order.order.id,
        checkoutUrl: phoneApprovalPath(provider, order.order.id),
        provider,
        promo,
      }
    }

    const attempt = await createPaymentAttempt({
      orderId: order.order.id,
      provider,
      userId: identity.userId,
      returnUrl: `${APP_URL}/orders/${order.order.id}/confirmation`,
    })

    return {
      ok: true,
      orderId: order.order.id,
      checkoutUrl: attempt.payment.checkoutUrl,
      provider,
      promo,
    }
  } catch (error: any) {
    console.error("startCheckoutAction failed", error)
    return { ok: false, error: error?.message ?? "Unable to start checkout" }
  }
}

/**
 * Apply a promo code to an existing pending order. Useful for the case where
 * the buyer enters a code on the checkout screen for an order that has
 * already been created. The server action mirrors the SQL RPC contract.
 */
export async function applyPromoCodeAction(orderId: string, code: string): Promise<PromoApplyResult> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return { applied: false, reason: "code_invalid" }

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) return { applied: false, reason: "order_not_owned" }

  return runApplyPromoCode(orderId, code, user.id)
}

async function runApplyPromoCode(orderId: string, code: string, userId: string): Promise<PromoApplyResult> {
  const admin = createAdminClient()
  const { data, error } = await admin.rpc("fn_apply_promo_code_to_order", {
    p_order_id: orderId,
    p_code: code,
    p_user_id: userId,
  })

  if (error) {
    console.error("fn_apply_promo_code_to_order failed", error)
    return { applied: false, reason: "code_invalid" }
  }

  const payload = (data ?? {}) as {
    applied?: boolean
    label?: string
    adjustment_cents?: number
    reason?: string
  }

  if (!payload.applied) {
    return { applied: false, reason: payload.reason ?? "code_invalid" }
  }

  return {
    applied: true,
    label: payload.label,
    adjustmentCents: payload.adjustment_cents,
  }
}
