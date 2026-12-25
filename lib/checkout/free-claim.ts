import { normalizeBuyerPhone } from "@/lib/checkout/contact"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Env = Readonly<Record<string, string | undefined>>

/** The UAT pilot's approved test phone, as E.164, or null. */
function pilotPhone(env: Env): string | null {
  const configured = env.TICKETIV_UAT_FREE_CLAIM_RECIPIENT_PHONE?.trim()
  return configured ? normalizeBuyerPhone(configured) : null
}

export function isFreeClaimPilotEvent(eventId: string, env: Env = process.env): boolean {
  const configured = env.TICKETIV_UAT_FREE_CLAIM_EVENT_ID?.trim()
  // The pilot needs an approved test inbox or test phone to deliver to.
  const hasRecipient = !!normalizeFreeClaimEmail(env.TICKETIV_UAT_FREE_CLAIM_RECIPIENT) || !!pilotPhone(env)
  return env.DEPLOYMENT_ENV === "uat"
    && hasRecipient
    && !!configured && UUID_RE.test(configured) && configured.toLowerCase() === eventId.toLowerCase()
}

export function normalizeFreeClaimEmail(value: unknown): string | null {
  if (typeof value !== "string") return null
  const email = value.trim()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  return email
}

export function isComplimentaryCart(lines: readonly { priceMinor: number }[]): boolean {
  return lines.length > 0 && lines.every((line) => line.priceMinor === 0)
}

export function isFreeClaimRequestId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value)
}

export function isFreeClaimPilotRecipient(email: string, env: Env = process.env): boolean {
  const configured = normalizeFreeClaimEmail(env.TICKETIV_UAT_FREE_CLAIM_RECIPIENT)
  return env.DEPLOYMENT_ENV === "uat" && !!configured && configured.toLowerCase() === email.toLowerCase()
}

/** True for the pilot's approved test phone (any formatting of it). */
export function isFreeClaimPilotPhone(phone: string, env: Env = process.env): boolean {
  const configured = pilotPhone(env)
  return env.DEPLOYMENT_ENV === "uat" && !!configured && normalizeBuyerPhone(phone) === configured
}

/**
 * The pilot contacts a claim may use: each given contact must be approved,
 * and at least one must be given. Returns the contacts to deliver to, or null.
 */
export function freeClaimPilotContacts(
  email: string | null,
  phone: string | null,
  env: Env = process.env,
): { email: string | null; phone: string | null } | null {
  if (!email && !phone) return null
  if (email && !isFreeClaimPilotRecipient(email, env)) return null
  if (phone && !isFreeClaimPilotPhone(phone, env)) return null
  return { email, phone }
}
