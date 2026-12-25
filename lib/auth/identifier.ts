import { isValidBuyerEmail, normalizeBuyerPhone } from "@/lib/checkout/contact"

/**
 * What someone typed to sign in: an email address or a cellphone number.
 * Anything with an "@" is treated as an email, so a mistyped email gets an
 * email error rather than a phone one. Phones come back as E.164.
 */
export type LoginIdentifier = { kind: "email"; email: string } | { kind: "phone"; phone: string }

export function parseLoginIdentifier(input: string): LoginIdentifier | null {
  const value = input.trim()
  if (!value) return null
  if (value.includes("@")) {
    const email = value.toLowerCase()
    return isValidBuyerEmail(email) ? { kind: "email", email } : null
  }
  const phone = normalizeBuyerPhone(value)
  return phone ? { kind: "phone", phone } : null
}

/** "+26876123456" → "+268 7612 3456" for display; other numbers as given. */
export function formatPhoneForDisplay(phone: string): string {
  const match = /^\+268(\d{4})(\d{4})$/.exec(phone)
  return match ? `+268 ${match[1]} ${match[2]}` : phone
}

/** Supabase stores phones without the "+"; add it back. */
export function authPhoneToE164(phone: string | null | undefined): string | null {
  if (!phone) return null
  const digits = phone.replace(/\D/g, "")
  return digits ? `+${digits}` : null
}

/** A six-digit SMS code, spaces ignored. */
export function normalizeSmsCode(input: string): string | null {
  const code = input.replace(/\s/g, "")
  return /^\d{6}$/.test(code) ? code : null
}
