"use server"

import { headers } from "next/headers"

import type { AuthFormState } from "@/lib/auth/form-state"
import { landingForSession } from "@/lib/auth/landing"
import { parseLoginIdentifier, normalizeSmsCode } from "@/lib/auth/identifier"
import { explainOtpError, explainPasswordAuthError } from "@/lib/auth/messages"
import { isValidEmail } from "@/lib/auth/organizer-signup"
import { safeNext } from "@/lib/auth/redirect"
import { normalizeBuyerPhone } from "@/lib/checkout/contact"
import { getTicketivPublicOrigin } from "@/lib/public-url"
import { rateLimit } from "@/lib/rate-limit"
import { createClient } from "@/lib/supabase/server"

const MIN_PASSWORD_LENGTH = 8

function field(formData: FormData, name: string): string {
  const value = formData.get(name)
  return typeof value === "string" ? value.trim() : ""
}

/**
 * Login with an email address or a cellphone number, plus the password.
 *
 * One request: the session cookies are set on this response and the landing
 * page is worked out from the fresh session. No follow-up getUser, profile
 * bootstrap RPC (the sign-up trigger creates the profile) or /launch hop.
 */
export async function loginAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const typed = field(formData, "identifier") || field(formData, "email")
  const password = typeof formData.get("password") === "string" ? (formData.get("password") as string) : ""
  const identifier = parseLoginIdentifier(typed)
  const values = { email: identifier?.kind === "email" ? identifier.email : typed }

  if (!identifier) {
    return {
      status: "error",
      message: "Enter your email address (name@example.com) or cellphone number (7612 3456).",
      values,
    }
  }
  if (!password) return { status: "error", message: "Enter your password.", values }

  const supabase = await createClient()
  const { data, error } = await supabase.auth.signInWithPassword(
    identifier.kind === "email" ? { email: identifier.email, password } : { phone: identifier.phone, password },
  )
  if (error || !data.session || !data.user) {
    return { status: "error", message: explainPasswordAuthError(error?.message ?? "", "login"), values }
  }

  const redirectTo =
    safeNext(formData.get("next")) ?? (await landingForSession(data.session.access_token, data.user.id))
  return { status: "success", redirectTo }
}

/**
 * Account sign-up with a password and either an email address or a cellphone
 * number. Email accounts confirm by link; phone accounts get a six-digit SMS
 * code (sent through our SMS provider by the Supabase "Send SMS" hook) that
 * verifyPhoneSignupAction checks. The database trigger creates the profile.
 */
export async function signupAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const method = field(formData, "method") === "phone" ? "phone" : "email"
  const firstName = field(formData, "firstName")
  const surname = field(formData, "surname")
  const typedPhone = field(formData, "phone")
  const email = field(formData, "email").toLowerCase()
  const password = typeof formData.get("password") === "string" ? (formData.get("password") as string) : ""
  const values = { method, firstName, surname, phone: typedPhone, email }

  if (!firstName || !surname) {
    return { status: "error", message: "First name and surname are required.", values }
  }
  if (firstName.length > 100 || surname.length > 100) {
    return { status: "error", message: "Names must be 100 characters or fewer.", values }
  }
  const phone = method === "phone" ? normalizeBuyerPhone(typedPhone) : null
  if (method === "phone" && !phone) {
    return {
      status: "error",
      message: "Enter your cellphone number: 8 digits for Eswatini, or + and the country code.",
      values,
    }
  }
  if (method === "email" && !isValidEmail(email)) {
    return { status: "error", message: "Enter a valid email address, for example name@example.com.", values }
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { status: "error", message: `Use a password with at least ${MIN_PASSWORD_LENGTH} characters.`, values }
  }

  const next = safeNext(formData.get("next")) ?? "/"
  const metadata = {
    first_name: firstName,
    surname,
    // A phone typed on an email sign-up is kept as the contact number.
    ...(phone || typedPhone ? { phone: phone ?? typedPhone } : {}),
    display_name: `${firstName} ${surname}`,
    signup_intent: "account",
  }
  const supabase = await createClient()

  if (phone) {
    // Each sign-up sends a paid SMS: cap attempts per number.
    const limit = await rateLimit("auth:phone-signup", phone, 3, 15 * 60)
    if (!limit.allowed) {
      return { status: "error", message: "Too many attempts. Wait a few minutes, then try again.", values }
    }
    const { data, error } = await supabase.auth.signUp({ phone, password, options: { channel: "sms", data: metadata } })
    if (error) return { status: "error", message: explainPasswordAuthError(error.message, "signup"), values }
    if (data.session) return { status: "success", redirectTo: next }
    return {
      status: "verify-phone",
      message: "We sent a six-digit code to your cellphone. Enter it to finish creating your account.",
      values: { phone, next },
    }
  }

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: `${await requestOrigin()}/auth/callback?next=${encodeURIComponent(next)}`,
      data: metadata,
    },
  })

  if (error) return { status: "error", message: explainPasswordAuthError(error.message, "signup"), values }
  if (!data.session) {
    return {
      status: "check-email",
      message: "Account created. Check your email for the confirmation link, then log in with your password.",
    }
  }
  return { status: "success", redirectTo: next }
}

/** Finish a phone sign-up with the SMS code; the session starts here. */
export async function verifyPhoneSignupAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const phone = normalizeBuyerPhone(field(formData, "phone"))
  const token = normalizeSmsCode(field(formData, "code"))
  const next = safeNext(formData.get("next")) ?? "/"
  const values = { phone: phone ?? "", next }
  if (!phone) return { status: "error", message: "Start the sign-up again.", values }
  if (!token) return { status: "verify-phone", message: "Enter the six digits from the SMS.", values }

  const supabase = await createClient()
  const { data, error } = await supabase.auth.verifyOtp({ phone, token, type: "sms" })
  if (error || !data.session) {
    return { status: "verify-phone", message: explainOtpError(error?.message ?? "invalid"), values }
  }
  return { status: "success", redirectTo: next }
}

/** Send the sign-up code again (rate-limited; each one is a paid SMS). */
export async function resendPhoneSignupCodeAction(phoneInput: string): Promise<{ ok: boolean; message: string }> {
  const phone = normalizeBuyerPhone(phoneInput)
  if (!phone) return { ok: false, message: "Start the sign-up again." }
  const limit = await rateLimit("auth:phone-resend", phone, 3, 15 * 60)
  if (!limit.allowed) return { ok: false, message: "Too many codes requested. Wait a few minutes, then try again." }
  const supabase = await createClient()
  const { error } = await supabase.auth.resend({ type: "sms", phone })
  return error ? { ok: false, message: explainOtpError(error.message) } : { ok: true, message: "A new code is on its way." }
}

/**
 * Password reset for a cellphone account: text a one-time code. Never says
 * whether the number has an account.
 */
export async function requestPhonePasswordResetAction(phoneInput: string): Promise<{ ok: boolean; message: string }> {
  const phone = normalizeBuyerPhone(phoneInput)
  if (!phone) return { ok: false, message: "Enter your cellphone number: 8 digits for Eswatini, or + and the country code." }
  const limit = await rateLimit("auth:phone-reset", phone, 3, 15 * 60)
  if (!limit.allowed) return { ok: false, message: "Too many codes requested. Wait a few minutes, then try again." }
  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithOtp({ phone, options: { shouldCreateUser: false, channel: "sms" } })
  if (error && !/not found|signups not allowed/i.test(error.message)) {
    console.error("[auth] phone reset code:", error.message)
  }
  return { ok: true, message: "If that number has a Ticketiv account, a six-digit code is on its way." }
}

/** Check the reset code; the session it starts lets /reset-password set a new password. */
export async function verifyPhonePasswordResetAction(phoneInput: string, codeInput: string): Promise<{ ok: boolean; message?: string }> {
  const phone = normalizeBuyerPhone(phoneInput)
  const token = normalizeSmsCode(codeInput)
  if (!phone || !token) return { ok: false, message: "Enter the six digits from the SMS." }
  const supabase = await createClient()
  const { data, error } = await supabase.auth.verifyOtp({ phone, token, type: "sms" })
  if (error || !data.session) return { ok: false, message: explainOtpError(error?.message ?? "invalid") }
  return { ok: true }
}

/** The origin the form was posted from (preview deploys, the organizer host), as the browser reported it. */
async function requestOrigin(): Promise<string> {
  const origin = (await headers()).get("origin")
  // Supabase only accepts redirect URLs on its allowlist, so a forged Origin can't redirect elsewhere.
  return origin && /^https?:\/\/[^/]+$/.test(origin) ? origin : getTicketivPublicOrigin()
}
