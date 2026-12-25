// How a buyer gets their tickets: an email address, a cellphone number, or
// both. Shared by the checkout screens (pay-button blocker) and the checkout
// server action, so the rules can't drift. Pure, no server-only imports.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isValidBuyerEmail(input: string): boolean {
  return EMAIL.test(input.trim())
}

/**
 * A cellphone number as E.164 ("+26876123456"), or null when it can't be one.
 * Accepts Eswatini numbers written locally (7612 3456), with the country code
 * (268 7612 3456, +268 7612 3456) and other international numbers with a "+"
 * or "00" prefix. Spaces, dashes and brackets are ignored.
 */
export function normalizeBuyerPhone(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  const international = trimmed.startsWith("+") || trimmed.startsWith("00")
  let digits = trimmed.replace(/\D/g, "")
  if (trimmed.startsWith("00")) digits = digits.slice(2)

  if (!international) {
    // Local Eswatini number, or one written with 268 but no "+".
    if (/^\d{8}$/.test(digits)) return `+268${digits}`
    if (/^268\d{8}$/.test(digits)) return `+${digits}`
    return null
  }
  if (digits.startsWith("268")) return /^268\d{8}$/.test(digits) ? `+${digits}` : null
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null
}

export interface BuyerContactInput {
  email: string
  phone: string
  /** The chosen payment method can't take a payment without an email (Paystack). */
  emailRequired?: boolean
  /** WhatsApp or SMS ticket delivery is configured, so a phone alone is enough. */
  phoneDelivery?: boolean
}

export type BuyerContactCheck =
  | { ok: true; email: string | null; phone: string | null }
  | { ok: false; reason: "missing" | "email_invalid" | "phone_invalid" | "email_required" | "email_required_for_phone" }

export function checkBuyerContact({
  email,
  phone,
  emailRequired = false,
  phoneDelivery = true,
}: BuyerContactInput): BuyerContactCheck {
  const trimmedEmail = email.trim()
  const trimmedPhone = phone.trim()
  if (trimmedEmail && !isValidBuyerEmail(trimmedEmail)) return { ok: false, reason: "email_invalid" }
  const normalizedPhone = trimmedPhone ? normalizeBuyerPhone(trimmedPhone) : null
  // Without phone delivery the phone field is hidden, so a bad saved number
  // must not block the buyer; it's simply not kept.
  if (trimmedPhone && !normalizedPhone && phoneDelivery) return { ok: false, reason: "phone_invalid" }
  if (!trimmedEmail && !phoneDelivery) return { ok: false, reason: "email_required_for_phone" }
  if (!trimmedEmail && !normalizedPhone) return { ok: false, reason: "missing" }
  if (!trimmedEmail && emailRequired) return { ok: false, reason: "email_required" }
  return { ok: true, email: trimmedEmail || null, phone: normalizedPhone }
}

/** Short label for the pay button. */
export const BUYER_CONTACT_BLOCKER: Record<Exclude<BuyerContactCheck, { ok: true }>["reason"], string> = {
  missing: "Add your email or phone",
  email_invalid: "Check your email",
  phone_invalid: "Check your phone number",
  email_required: "Card payments need an email",
  email_required_for_phone: "Add your email",
}

/** Full sentence for the server action's error. */
export const BUYER_CONTACT_ERROR: Record<Exclude<BuyerContactCheck, { ok: true }>["reason"], string> = {
  missing: "Add an email address or cellphone number to receive your tickets.",
  email_invalid: "Check your email address.",
  phone_invalid: "Check your cellphone number. Use 8 digits for an Eswatini number, or start with + and the country code.",
  email_required: "Card payments need an email address for the receipt. Add one, or choose another payment method.",
  email_required_for_phone: "Add an email address to receive your tickets. Delivery by phone isn't available right now.",
}
