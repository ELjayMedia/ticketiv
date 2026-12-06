"use server"

import { after } from "next/server"

import { ensureCheckoutIdentity } from "@/lib/auth/checkout-identity"
import { isFreeClaimPilotEvent, isFreeClaimPilotRecipient, isFreeClaimRequestId, normalizeFreeClaimEmail } from "@/lib/checkout/free-claim"
import { parseCheckoutItems, type ParsedCheckoutItem } from "@/lib/checkout/parse-items"
import { assertEventTransactionsOpen } from "@/lib/events/lifecycle-server"
import { drainPaymentOutbox } from "@/lib/payments/outbox"
import { rateLimit } from "@/lib/rate-limit"
import { createAdminClient } from "@/lib/supabase/admin"

type ClaimResult = { ok: true; orderId: string } | { ok: false; error: string }

export async function claimFreeTicketsAction(eventId: string, selection: unknown, buyerEmail: unknown, claimId: unknown): Promise<ClaimResult> {
  if (typeof eventId !== "string" || !isFreeClaimPilotEvent(eventId)) {
    return { ok: false, error: "Free ticket claims are not available for this event." }
  }
  const email = normalizeFreeClaimEmail(buyerEmail)
  if (!email) return { ok: false, error: "Enter a valid email address to receive your tickets." }
  if (!isFreeClaimPilotRecipient(email)) return { ok: false, error: "Use the approved UAT test inbox to claim these tickets." }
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
      args: { p_event_id: string; p_buyer_id: string; p_buyer_email: string; p_items: ParsedCheckoutItem[]; p_claim_id: string },
    ) => Promise<{ data: string | null; error: { message: string } | null }>)("fn_claim_complimentary_order", {
      p_event_id: eventId,
      p_buyer_id: identity.userId,
      p_buyer_email: email,
      p_items: parsed.items,
      p_claim_id: claimId,
    })
    if (error || !data) {
      if (error?.message === "free_checkout_price_changed") {
        return { ok: false, error: "One or more tickets are no longer free. Go back to review your selection." }
      }
      console.error("[free-claim] order claim failed", { eventId, reason: error?.message?.split(":")[0] })
      return { ok: false, error: "Couldn’t claim these tickets. Check availability and try again." }
    }
    after(async () => { await drainPaymentOutbox(1, data) })
    return { ok: true, orderId: data }
  } catch {
    return { ok: false, error: "Couldn’t claim these tickets. Check availability and try again." }
  }
}
