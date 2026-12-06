const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isFreeClaimPilotEvent(eventId: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const configured = env.TICKETIV_UAT_FREE_CLAIM_EVENT_ID?.trim()
  return env.DEPLOYMENT_ENV === "uat"
    && !!normalizeFreeClaimEmail(env.TICKETIV_UAT_FREE_CLAIM_RECIPIENT)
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

export function isFreeClaimPilotRecipient(email: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const configured = normalizeFreeClaimEmail(env.TICKETIV_UAT_FREE_CLAIM_RECIPIENT)
  return env.DEPLOYMENT_ENV === "uat" && !!configured && configured.toLowerCase() === email.toLowerCase()
}
