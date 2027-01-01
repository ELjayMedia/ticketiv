import "server-only"

import { APP_URL } from "@/lib/env"
import { assertEventTransactionsOpen } from "@/lib/events/lifecycle-server"
import { createPaymentAttempt } from "@/lib/payments"
import { assertPaymentProviderAvailableForEvent } from "@/lib/payments/availability"
import { completeSpecialCheckoutForBuyer, type SpecialCheckoutKind } from "@/lib/payments/special-checkout"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * Starting a resale or waitlist payment (TICK-465).
 *
 * The database creates the pending order and payment; this sends the buyer to
 * Paystack for it. Only Paystack is offered, because special-checkout.ts can
 * only settle these payments from a Paystack webhook or verification.
 */

const PROVIDER = "paystack"

const CHECKOUT_PATH = {
  resale_checkout: "/resale/checkout",
  waitlist_checkout: "/checkout/waitlist",
} as const satisfies Record<SpecialCheckoutKind, string>

const PAID_PATH = {
  resale_checkout: "/tickets?resale=completed",
  waitlist_checkout: "/tickets?waitlist=fulfilled",
} as const satisfies Record<SpecialCheckoutKind, string>

const SUBJECT_KEY = {
  resale_checkout: "listing_id",
  waitlist_checkout: "waitlist_id",
} as const satisfies Record<SpecialCheckoutKind, string>

/** A refusal whose message is written for the buyer. */
export class SpecialCheckoutUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SpecialCheckoutUnavailableError"
  }
}

interface PendingCheckout {
  orderId: string
  paymentId: string
}

function isPast(value: string | null | undefined) {
  return Boolean(value) && new Date(value as string).getTime() <= Date.now()
}

/** The event and ticket type being bought, once the listing or offer is known to be open. */
async function loadSubject(kind: SpecialCheckoutKind, subjectId: string, buyerId: string) {
  const admin = createAdminClient()

  if (kind === "resale_checkout") {
    const { data, error } = await admin
      .from("resale_listings")
      .select("status, listing_expires_at, order_items:order_item_id(ticket_type_id, ticket_types:ticket_type_id(event_id))")
      .eq("id", subjectId)
      .maybeSingle<{
        status: string
        listing_expires_at: string | null
        order_items: { ticket_type_id: string; ticket_types: { event_id: string } | null } | null
      }>()
    if (error) throw new Error(`Unable to load listing: ${error.message}`)
    const eventId = data?.order_items?.ticket_types?.event_id
    if (!data || !eventId || data.status !== "active" || isPast(data.listing_expires_at)) {
      throw new SpecialCheckoutUnavailableError("This listing has been sold or has expired. Choose another resale ticket.")
    }
    return { eventId, ticketTypeId: data.order_items!.ticket_type_id }
  }

  const { data, error } = await admin
    .from("waitlists")
    .select("status, offer_expires_at, event_id, ticket_type_id")
    .eq("id", subjectId)
    .eq("user_id", buyerId)
    .maybeSingle<{ status: string; offer_expires_at: string | null; event_id: string; ticket_type_id: string | null }>()
  if (error) throw new Error(`Unable to load waitlist offer: ${error.message}`)
  const open = data && ["offered", "checkout_pending"].includes(data.status)
  if (!open || !data.ticket_type_id || !data.offer_expires_at || isPast(data.offer_expires_at)) {
    throw new SpecialCheckoutUnavailableError("This waitlist offer has expired or is no longer available.")
  }
  return { eventId: data.event_id, ticketTypeId: data.ticket_type_id }
}

/** The buyer's unpaid checkout for the same listing or offer, so trying again never makes a second order. */
async function findPendingCheckout(
  kind: SpecialCheckoutKind,
  subjectId: string,
  buyerId: string,
): Promise<PendingCheckout | null> {
  const { data, error } = await createAdminClient()
    .from("payments")
    .select("id, order_id, orders!inner(buyer_id, status)")
    .eq("status", "pending")
    .eq("payload->>kind", kind)
    .eq(`payload->>${SUBJECT_KEY[kind]}`, subjectId)
    .eq("orders.buyer_id", buyerId)
    .eq("orders.status", "pending")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string; order_id: string }>()
  if (error) throw new Error(`Unable to load pending checkout: ${error.message}`)
  return data ? { orderId: data.order_id, paymentId: data.id } : null
}

/**
 * Returns where to send the buyer: Paystack, or their tickets when an earlier
 * attempt turns out to be paid already.
 */
export async function startSpecialCheckoutPayment(input: {
  kind: SpecialCheckoutKind
  /** Resale listing id or waitlist offer id. */
  subjectId: string
  buyerId: string
  /** Creates the pending order as the signed-in buyer. */
  createCheckout: () => Promise<PendingCheckout>
}): Promise<string> {
  const { eventId, ticketTypeId } = await loadSubject(input.kind, input.subjectId, input.buyerId)
  await assertEventTransactionsOpen(eventId)
  // Checked before an order exists, so a refusal leaves nothing behind.
  await assertPaymentProviderAvailableForEvent(eventId, PROVIDER, [ticketTypeId])

  const pending = await findPendingCheckout(input.kind, input.subjectId, input.buyerId)
  if (pending) {
    // They may have paid and lost the way back. Never charge them twice.
    const earlier = await completeSpecialCheckoutForBuyer({
      paymentId: pending.paymentId,
      buyerId: input.buyerId,
      expectedKind: input.kind,
      expectedSubjectId: input.subjectId,
    })
    if (earlier.ok) return PAID_PATH[input.kind]
    if (earlier.reason === "mismatch") {
      throw new SpecialCheckoutUnavailableError("An earlier payment needs checking. Contact support before trying again.")
    }
  }
  const checkout = pending ?? (await input.createCheckout())

  const returnUrl = new URL(`${CHECKOUT_PATH[input.kind]}/${input.subjectId}`, APP_URL)
  returnUrl.searchParams.set("orderId", checkout.orderId)
  returnUrl.searchParams.set("paymentId", checkout.paymentId)

  const { payment } = await createPaymentAttempt({
    orderId: checkout.orderId,
    provider: PROVIDER,
    userId: input.buyerId,
    returnUrl: returnUrl.toString(),
    special: { paymentId: checkout.paymentId, eventId, ticketTypeId },
  })
  if (!payment.checkoutUrl) throw new Error("Paystack did not return a checkout address")
  return payment.checkoutUrl
}
