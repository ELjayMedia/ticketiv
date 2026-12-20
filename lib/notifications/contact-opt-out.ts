import "server-only"

import crypto from "node:crypto"

/**
 * Signed "stop these messages" links. The token carries a contact key
 * (e:<email> or p:<digits>, as public.fn_contact_key builds it) and an HMAC
 * with a key derived from TICKET_TOKEN_SECRET for this purpose only. No
 * expiry: an opt-out link must keep working.
 */
const PURPOSE = "ticketiv:contact-opt-out:v1"

function key(): Buffer | null {
  const secret = process.env.TICKET_TOKEN_SECRET
  return secret ? crypto.createHmac("sha256", secret).update(PURPOSE).digest() : null
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString("base64url")

export function contactKey(email: string | null, phone: string | null): string | null {
  const e = email?.trim().toLowerCase()
  if (e) return `e:${e}`
  const digits = phone?.replace(/\D/g, "")
  return digits ? `p:${digits}` : null
}

export function issueOptOutToken(contact: string): string | null {
  const k = key()
  if (!k || !/^(e|p):.+/.test(contact)) return null
  return `${b64url(contact)}.${b64url(crypto.createHmac("sha256", k).update(contact).digest())}`
}

export function verifyOptOutToken(token: string): string | null {
  const k = key()
  const [body, sig] = token.split(".")
  if (!k || !body || !sig) return null
  let contact: string
  try {
    contact = Buffer.from(body, "base64url").toString("utf8")
  } catch {
    return null
  }
  if (!/^(e|p):.+/.test(contact)) return null
  const expected = crypto.createHmac("sha256", k).update(contact).digest()
  const given = Buffer.from(sig, "base64url")
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? contact : null
}

/** "e:ada@example.com" → "a••@example.com"; "p:26876123456" → "•••• 3456". */
export function maskContact(contact: string): string {
  if (contact.startsWith("e:")) {
    const [user, domain] = contact.slice(2).split("@")
    return `${user.slice(0, 1)}••@${domain ?? ""}`
  }
  return `•••• ${contact.slice(-4)}`
}
