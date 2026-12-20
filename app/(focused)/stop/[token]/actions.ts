"use server"

import { verifyOptOutToken } from "@/lib/notifications/contact-opt-out"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * Stop follow-ups and marketing to the contact in a signed link. A button
 * press, not the page load, so link scanners in mail apps can't opt people
 * out by prefetching.
 */
export async function stopMessagesAction(token: string): Promise<{ ok: boolean }> {
  const contact = typeof token === "string" ? verifyOptOutToken(token) : null
  if (!contact) return { ok: false }
  const admin = createAdminClient()
  const { error } = await (admin.rpc as any)("fn_suppress_contact", {
    p_contact_key: contact,
    p_reason: "marketing_opt_out",
  })
  if (error) {
    console.error("[stop] suppress failed", error.message)
    return { ok: false }
  }
  return { ok: true }
}
