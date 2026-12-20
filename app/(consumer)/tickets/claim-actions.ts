"use server"

import { revalidatePath } from "next/cache"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { normalizeSmsCode } from "@/lib/auth/identifier"
import { explainOtpError } from "@/lib/auth/messages"
import { normalizeBuyerPhone } from "@/lib/checkout/contact"
import { buildTicketivPublicUrl } from "@/lib/public-url"
import { rateLimit } from "@/lib/rate-limit"

// TICK-78 — "Save my tickets" claim flow.
//
// Anonymous buyer adds an email -> Supabase sends a confirmation magic link
// -> existing /auth/confirm route verifies and sets the email on the SAME
// anon user, so `auth.uid()` (and therefore every order they own, every
// RLS-scoped /tickets read, every notifications row) stays attached. No
// data migration. Once confirmed, `is_anonymous` flips false and the user
// can sign back in by email from any device.

export interface ClaimEmailResult {
  ok: boolean
  message: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function requestEmailClaimAction(email: string): Promise<ClaimEmailResult> {
  const trimmed = email.trim()
  if (!EMAIL_RE.test(trimmed)) {
    return { ok: false, message: "Enter a valid email address." }
  }

  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, message: "Sign-in is unavailable right now." }

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { ok: false, message: "Open this page after starting checkout — we could not find your session." }
  }
  if (!(user as { is_anonymous?: boolean }).is_anonymous) {
    return { ok: true, message: "This account already has an email saved." }
  }

  const { error } = await supabase.auth.updateUser(
    { email: trimmed },
    // After the link, set a password so the account works on other devices.
    { emailRedirectTo: buildTicketivPublicUrl(`/auth/confirm?next=${encodeURIComponent("/account/settings?tab=security")}`) },
  )
  if (error) {
    console.error("[claim] updateUser failed", error)
    return {
      ok: false,
      message: "We could not send the confirmation. If you already have a Ticketiv account with that email, sign in instead.",
    }
  }

  return {
    ok: true,
    message: "Check your inbox — tap the link to save your tickets to this email.",
  }
}

// Guest → account with a cellphone. The guest session's user gets the number
// (Supabase texts a code through the Send SMS hook); once the code checks out
// the same user — and every order it owns — is a permanent account, and the
// password is set. Mirrors the email flow above, which confirms by link.
export async function requestPhoneClaimAction(phoneInput: string): Promise<ClaimEmailResult & { phone?: string }> {
  const phone = normalizeBuyerPhone(phoneInput)
  if (!phone) return { ok: false, message: "Enter your cellphone number: 8 digits for Eswatini, or + and the country code." }

  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, message: "Sign-in is unavailable right now." }
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user || !(user as { is_anonymous?: boolean }).is_anonymous) {
    return { ok: false, message: "Open this page after checkout — we could not find your guest session." }
  }
  const limit = await rateLimit("auth:guest-phone", phone, 3, 15 * 60)
  if (!limit.allowed) return { ok: false, message: "Too many codes requested. Wait a few minutes, then try again." }

  const { error } = await supabase.auth.updateUser({ phone })
  if (error) {
    const lower = error.message.toLowerCase()
    if (lower.includes("already") && (lower.includes("registered") || lower.includes("exists"))) {
      return {
        ok: false,
        message: "That number already has a Ticketiv account. Log in with it: these tickets are added to your account automatically.",
      }
    }
    console.error("[claim] phone updateUser failed", error.message)
    return { ok: false, message: "We couldn't text a code to that number. Check it and try again." }
  }
  return { ok: true, phone, message: "We texted you a six-digit code." }
}

export async function confirmPhoneClaimAction(
  phoneInput: string,
  codeInput: string,
  password: string,
): Promise<ClaimEmailResult> {
  const phone = normalizeBuyerPhone(phoneInput)
  const token = normalizeSmsCode(codeInput)
  if (!phone || !token) return { ok: false, message: "Enter the six digits from the SMS." }
  if (password.length < 8) return { ok: false, message: "Use a password with at least 8 characters." }

  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, message: "Sign-in is unavailable right now." }
  const { error } = await supabase.auth.verifyOtp({ phone, token, type: "phone_change" })
  if (error) return { ok: false, message: explainOtpError(error.message) }

  const { error: passwordError } = await supabase.auth.updateUser({ password })
  revalidatePath("/tickets")
  if (passwordError) {
    console.error("[claim] set password after phone claim failed", passwordError.message)
    return {
      ok: true,
      message: "Your tickets are saved to your cellphone number. Set a password in Account settings to log in on other devices.",
    }
  }
  return { ok: true, message: "Done. Your tickets are saved — log in with your cellphone number and password on any device." }
}

// TICK-271 — cross-account claim. When a signed-in (verified) user previously
// bought as a guest under a different anonymous session, re-attach those orders
// to their account by matching the verified email/phone. Idempotent.
export interface ClaimOrdersResult {
  ok: boolean
  claimed: number
  message: string
}

export async function claimGuestOrdersAction(): Promise<ClaimOrdersResult> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, claimed: 0, message: "Sign-in is unavailable right now." }

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false, claimed: 0, message: "Please sign in first." }

  const { data, error } = await supabase.rpc("fn_claim_guest_orders")
  if (error) {
    console.error("[claim] guest orders failed", error)
    return { ok: false, claimed: 0, message: "We could not add your past orders. Please try again." }
  }

  const claimed = typeof data === "number" ? data : 0
  revalidatePath("/tickets")
  revalidatePath("/me")
  return {
    ok: true,
    claimed,
    message:
      claimed > 0
        ? `Added ${claimed} past order${claimed === 1 ? "" : "s"} to your account.`
        : "No past orders found to add.",
  }
}
