// UAT is a copy of production data, so its customer and attendee addresses are real.
// On DEPLOYMENT_ENV=uat every outbound email is limited to explicitly approved test
// inboxes: UAT_EMAIL_ALLOWLIST (comma-separated) plus the free-claim pilot recipient.
// Fails closed: an empty allowlist means UAT sends no email at all. Other environments
// are unaffected.

export function uatEmailRecipientAllowed(
  to: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env.DEPLOYMENT_ENV?.trim().toLowerCase() !== "uat") return true
  const recipient = to.trim().toLowerCase()
  if (!recipient) return false
  const allowed = [...(env.UAT_EMAIL_ALLOWLIST ?? "").split(","), env.TICKETIV_UAT_FREE_CLAIM_RECIPIENT ?? ""]
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
  return allowed.includes(recipient)
}

const phoneDigits = (value: string) => value.replace(/\D/g, "").replace(/^00/, "")

/**
 * The phone counterpart of uatEmailRecipientAllowed, for WhatsApp and SMS:
 * on UAT only numbers in UAT_PHONE_ALLOWLIST (comma-separated) or the
 * free-claim pilot phone (TICKETIV_UAT_FREE_CLAIM_RECIPIENT_PHONE) are
 * messaged. Numbers are compared on digits, so "+268 7612 3456" and
 * "26876123456" match. Fails closed like the email guard.
 */
export function uatPhoneRecipientAllowed(
  to: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env.DEPLOYMENT_ENV?.trim().toLowerCase() !== "uat") return true
  const recipient = phoneDigits(to)
  if (!recipient) return false
  return [...(env.UAT_PHONE_ALLOWLIST ?? "").split(","), env.TICKETIV_UAT_FREE_CLAIM_RECIPIENT_PHONE ?? ""]
    .map(phoneDigits)
    .filter(Boolean)
    .includes(recipient)
}
