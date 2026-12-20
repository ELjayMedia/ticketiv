import "server-only"

import { normalizeBuyerPhone } from "@/lib/checkout/contact"
import { sendEmail } from "@/lib/notifications/channels/email"
import { isSmsConfigured, sendSms } from "@/lib/notifications/channels/sms"
import { issueOptOutToken } from "@/lib/notifications/contact-opt-out"
import { createAdminClient } from "@/lib/supabase/admin"

/**
 * One "your tickets are waiting — create an account" message per guest,
 * 12 hours to 14 days after their event, to guests who still have no account
 * for that email/phone. Email when we have one, otherwise SMS. Every message
 * carries a signed link to stop them. Off unless
 * GUEST_SIGNUP_FOLLOWUP_ENABLED=true, so switching it on is a decision.
 */
export interface GuestFollowupResult {
  enabled: boolean
  claimed: number
  sent: number
  released: number
  failed: number
}

interface Candidate {
  contact_key: string
  order_id: string
  email: string | null
  phone: string | null
  event_title: string | null
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

export function renderGuestFollowup(input: { eventTitle: string; signupUrl: string; stopUrl: string }) {
  const event = input.eventTitle || "your event"
  const subject = `Keep your ${event} tickets in a Ticketiv account`
  const text = [
    `Thanks for going to ${event}.`,
    "",
    "You bought your tickets as a guest. Create a free Ticketiv account with the same email or cellphone number and they move into it, so you can find them, transfer them and get them back next time.",
    "",
    `Create your account: ${input.signupUrl}`,
    "",
    `This is the only reminder we'll send. Don't want messages like this? ${input.stopUrl}`,
  ].join("\n")
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#111;max-width:520px;margin:0 auto;padding:24px">
<p>Thanks for going to <strong>${escapeHtml(event)}</strong>.</p>
<p>You bought your tickets as a guest. Create a free Ticketiv account with the same email or cellphone number and they move into it, so you can find them, transfer them and get them back next time.</p>
<p><a href="${escapeHtml(input.signupUrl)}" style="display:inline-block;background:#111;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Create your account</a></p>
<p style="color:#666;font-size:12px">This is the only reminder we'll send. <a href="${escapeHtml(input.stopUrl)}" style="color:#666">Don't want messages like this?</a></p>
</body></html>`
  const sms = `Ticketiv: thanks for going to ${event}. Save your tickets in a free account with this number: ${input.signupUrl} Stop: ${input.stopUrl}`
  return { subject, text, html, sms }
}

export async function sendGuestSignupFollowups(appUrl: string, limit = 50): Promise<GuestFollowupResult> {
  const result: GuestFollowupResult = { enabled: false, claimed: 0, sent: 0, released: 0, failed: 0 }
  if (process.env.GUEST_SIGNUP_FOLLOWUP_ENABLED !== "true") return result
  result.enabled = true

  const admin = createAdminClient()
  // Generated types predate these RPCs.
  const rpc = admin.rpc as any
  const { data, error } = await rpc("fn_claim_guest_signup_followups", { p_limit: limit })
  if (error) {
    console.error("[guest-followup] claim failed", error.message)
    return result
  }
  const candidates = (data ?? []) as Candidate[]
  result.claimed = candidates.length
  const smsReady = candidates.some((c) => !c.email) ? await isSmsConfigured().catch(() => false) : false

  for (const candidate of candidates) {
    const token = issueOptOutToken(candidate.contact_key)
    const phone = candidate.phone ? normalizeBuyerPhone(candidate.phone) ?? candidate.phone : null
    const channel = candidate.email ? "email" : phone && smsReady ? "sms" : null
    if (!token || !channel) {
      // Nothing to send with (or no signing secret): free the guest for a later run.
      await rpc("fn_mark_guest_signup_followup", { p_contact_key: candidate.contact_key, p_status: "released" })
      result.released++
      continue
    }

    const message = renderGuestFollowup({
      eventTitle: candidate.event_title ?? "",
      signupUrl: `${appUrl}/signup?next=/tickets`,
      stopUrl: `${appUrl}/stop/${token}`,
    })
    const sent =
      channel === "email"
        ? await sendEmail({ to: candidate.email!, subject: message.subject, html: message.html, text: message.text })
        : await sendSms({ to: phone!, body: message.sms })

    const status = sent.status === "sent" ? "sent" : sent.status === "skipped" ? "skipped" : "failed"
    await rpc("fn_mark_guest_signup_followup", {
      p_contact_key: candidate.contact_key,
      p_status: status,
      p_channel: channel,
      p_error: sent.status === "failed" ? sent.error : sent.status === "skipped" ? sent.reason : null,
    })
    await admin.from("notifications").insert({
      user_id: null,
      type: "guest_signup_followup",
      channel,
      status: sent.status,
      payload: { order_id: candidate.order_id, provider: sent.provider },
      last_error: sent.status === "failed" ? sent.error : null,
      sent_at: sent.status === "sent" ? new Date().toISOString() : null,
      dedupe_key: `guest_signup_followup:${candidate.contact_key}`,
    })
    if (status === "sent") result.sent++
    else result.failed++
  }
  return result
}
