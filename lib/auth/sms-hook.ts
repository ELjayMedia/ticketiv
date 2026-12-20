import "server-only"

import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Supabase Auth "Send SMS" hook verification (Standard Webhooks).
 *
 * Supabase signs `${webhook-id}.${webhook-timestamp}.${body}` with HMAC-SHA256
 * using the hook secret shown in the dashboard ("v1,whsec_<base64>"), and
 * sends one or more space-separated "v1,<base64 signature>" values in
 * webhook-signature. Requests older than five minutes are refused.
 */
const TOLERANCE_SECONDS = 5 * 60

function secretKey(secret: string): Buffer | null {
  const raw = secret.trim().replace(/^v1,/, "").replace(/^whsec_/, "")
  if (!raw) return null
  const key = Buffer.from(raw, "base64")
  return key.length > 0 ? key : null
}

export function verifySmsHookRequest(
  { id, timestamp, signature, body }: { id: string | null; timestamp: string | null; signature: string | null; body: string },
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !id || !timestamp || !signature) return false
  const key = secretKey(secret)
  if (!key) return false
  const sentAt = Number(timestamp)
  if (!Number.isFinite(sentAt) || Math.abs(nowSeconds - sentAt) > TOLERANCE_SECONDS) return false

  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest()
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",")
    if (version !== "v1" || !value) return false
    const given = Buffer.from(value, "base64")
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}

/** The text of the code message. No link, so it can't be mistaken for phishing. */
export function smsCodeMessage(otp: string): string {
  return `${otp} is your Ticketiv code. It expires in 10 minutes. Never share it - Ticketiv will never ask you for it.`
}
