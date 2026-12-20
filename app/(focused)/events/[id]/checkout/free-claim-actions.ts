"use server"

import { after } from "next/server"

import { ensureCheckoutIdentity } from "@/lib/auth/checkout-identity"
import { BUYER_CONTACT_ERROR, checkBuyerContact } from "@/lib/checkout/contact"
import { freeClaimPilotContacts, isFreeClaimPilotEvent, isFreeClaimRequestId } from "@/lib/checkout/free-claim"
import { isPhoneTicketDeliveryAvailable } from "@/lib/notifications/phone-delivery"
import { recordMarketingConsent } from "@/lib/checkout/marketing-consent"
import { parseCheckoutItems, type ParsedCheckoutItem } from "@/lib/checkout/parse-items"
import { assertEventTransactionsOpen } from "@/lib/events/lifecycle-server"
import { drainPaymentOutbox } from "@/lib/payments/outbox"
import { rateLimit } from "@/lib/rate-limit"
import { createAdminClient } from "@/lib/supabase/admin"

type ClaimResult = { ok: true; orderId: string } | { ok: false; error: string }

export async function claimFreeTicketsAction(
  eventId: string,
  selection: unknown,
  buyerContact: unknown,
  claimId: unknown,
): Promise<ClaimResult> {
  if (typeof eventId !== "string" || !isFreeClaimPilotEvent(eventId)) {
    return { ok: false, error: "Free ticket claims are not available for this event." }
  }
  const raw = (buyerContact && typeof buyerContact === "object" ? buyerContact : {}) as Record<string, unknown>
  const contact = checkBuyerContact({
    email: typeof raw.email === "string" ? raw.email.slice(0, 254) : "",
    phone: typeof raw.phone === "string" ? raw.phone.slice(0, 32) : "",
    phoneDelivery: await isPhoneTicketDeliveryAvailable(),
  })
  if (!contact.ok) return { ok: false, error: BUYER_CONTACT_ERROR[contact.reason] }
  if (!freeClaimPilotContacts(contact.email, contact.phone)) {
    return { ok: false, error: "Use the approved UAT test inbox or test phone to claim these tickets." }
  }
  if (!isFreeClaimRequestId(claimId)) return { ok: false, error: "Reload checkout and try again." }
  const parsed = parseCheckoutItems(selection)
  if (!parsed.ok) return { ok: false, error: parsed.error }

  try {
    await assertEventTransactionsOpen(eventId)
    const identity = await ensureCheckoutIdentity()
    if (!identity) return { ok: false, error: "Guest checkout is unavailable right now. Please try again." }
    const limit = await rateLimit("orders:create", `u:${identity.userId}`, 10, 60, { failClosed: true })
    if (!limit.allowed) return { ok: false, error: "Too many checkout attempts. Please wait a minute and try again." }

    const db = createAdminClient()
    // Generated types reflect the deployed schema, not the proposed migration.
    const { data, error } = await (db.rpc as unknown as (
      name: "fn_claim_complimentary_order",
      args: { p_event_id: string; p_buyer_id: string; p_buyer_email: string | null; p_items: ParsedCheckoutItem[]; p_claim_id: string; p_buyer_phone: string | null },
    ) => Promise<{ data: string | null; error: { message: string } | null }>)("fn_claim_complimentary_order", {
      p_event_id: eventId,
      p_buyer_id: identity.userId,
      p_buyer_email: contact.email,
      p_items: parsed.items,
      p_claim_id: claimId,
      p_buyer_phone: contact.phone,
    })
    if (error || !data) {
      if (error?.message === "free_checkout_price_changed") {
        return { ok: false, error: "One or more tickets are no longer free. Go back to review your selection." }
      }
      console.error("[free-claim] order claim failed", { eventId, reason: error?.message?.split(":")[0] })
      return { ok: false, error: "Couldn’t claim these tickets. Check availability and try again." }
    }
    if (raw.marketingOptIn === true) await recordMarketingConsent(data, "free_claim")
    after(async () => { await drainPaymentOutbox(1, data) })
    return { ok: true, orderId: data }
  } catch {
    return { ok: false, error: "Couldn’t claim these tickets. Check availability and try again." }
  }
}
