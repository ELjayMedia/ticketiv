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
