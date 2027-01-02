/**
 * TICK-576: how many complimentary tickets a guestlist fulfil request asks
 * for. fn_issue_guestlist treats a missing or zero quantity as "everything
 * left", so a request must always name a whole number of at least one; bad
 * input is refused rather than read as "issue them all". The database still
 * caps the number at what is left on the entry.
 */

export const MAX_FULFIL_QUANTITY = 10_000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value)
}

export type FulfilQuantity = { ok: true; quantity: number } | { ok: false; error: string }

export function parseFulfilQuantity(body: unknown): FulfilQuantity {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Send the number of tickets to issue." }
  }
  const raw = (body as { quantity?: unknown }).quantity
  const quantity =
    typeof raw === "number" ? raw : typeof raw === "string" && /^\s*\d+\s*$/.test(raw) ? Number(raw.trim()) : Number.NaN
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    return { ok: false, error: "The number of tickets to issue must be a whole number of 1 or more." }
  }
  if (quantity > MAX_FULFIL_QUANTITY) {
    return { ok: false, error: "That is more tickets than one guestlist entry can hold." }
  }
  return { ok: true, quantity }
}
