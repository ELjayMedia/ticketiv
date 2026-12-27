/**
 * TICK-569 — organiser promo codes: form parsing and RPC error copy.
 * Client-safe: no server imports.
 */

export type PromoDiscountType = "percent" | "fixed"

export interface PromoCodeInput {
  code: string
  discountType: PromoDiscountType
  /** Percent (1–100) or emalangeni amount as typed ("50", "12.50"). */
  value: string
  startsAt: string
  endsAt: string
  maxRedemptions: string
  perUserLimit: string
}

export interface ParsedPromoCode {
  code: string
  discountType: PromoDiscountType
  /** Percent for percent codes; cents for fixed codes (how checkout reads them). */
  value: number
  startsAt: string | null
  endsAt: string | null
  maxRedemptions: number | null
  perUserLimit: number | null
}

const CODE_PATTERN = /^[A-Z0-9_-]{3,32}$/

function optionalPositiveInt(raw: string): number | null | "invalid" {
  const s = raw.trim()
  if (s === "") return null
  const n = Number(s)
  if (!Number.isInteger(n) || n < 1) return "invalid"
  return n
}

function optionalDate(raw: string): string | null | "invalid" {
  const s = raw.trim()
  if (s === "") return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? "invalid" : d.toISOString()
}

export function parsePromoCodeInput(input: PromoCodeInput): { ok: true; value: ParsedPromoCode } | { ok: false; error: string } {
  const code = input.code.trim().toUpperCase()
  if (!CODE_PATTERN.test(code)) {
    return { ok: false, error: "Use 3 to 32 letters, numbers, dashes or underscores for the code." }
  }

  const n = Number(input.value.trim())
  let value: number
  if (input.discountType === "percent") {
    if (!Number.isFinite(n) || n <= 0 || n > 100) return { ok: false, error: "Enter a percentage from 1 to 100." }
    value = Math.round(n * 100) / 100
  } else if (input.discountType === "fixed") {
    if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "Enter an amount off above E0." }
    value = Math.round(n * 100)
    if (value < 1 || value > 10_000_000) return { ok: false, error: "Enter an amount off up to E100,000." }
  } else {
    return { ok: false, error: "Choose a percentage or an amount off." }
  }

  const startsAt = optionalDate(input.startsAt)
  const endsAt = optionalDate(input.endsAt)
  if (startsAt === "invalid" || endsAt === "invalid") return { ok: false, error: "Check the start and end dates." }
  if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
    return { ok: false, error: "The end date must be after the start date." }
  }

  const maxRedemptions = optionalPositiveInt(input.maxRedemptions)
  const perUserLimit = optionalPositiveInt(input.perUserLimit)
  if (maxRedemptions === "invalid" || perUserLimit === "invalid") {
    return { ok: false, error: "Usage limits must be whole numbers of 1 or more." }
  }

  return { ok: true, value: { code, discountType: input.discountType, value, startsAt, endsAt, maxRedemptions, perUserLimit } }
}

const RPC_ERROR_COPY: Record<string, string> = {
  forbidden: "You don't have permission to manage promo codes for this event.",
  event_not_found: "This event wasn't found.",
  code_invalid: "Use 3 to 32 letters, numbers, dashes or underscores for the code.",
  percent_invalid: "Enter a percentage from 1 to 100.",
  amount_invalid: "Enter an amount off up to E100,000.",
  discount_type_invalid: "Choose a percentage or an amount off.",
  dates_invalid: "The end date must be after the start date.",
  limit_invalid: "Usage limits must be whole numbers of 1 or more.",
  code_taken: "Your organisation already has a code with that name.",
  promo_not_found: "That promo code wasn't found.",
}

export function promoRpcErrorCopy(message: string | null | undefined): string {
  const key = Object.keys(RPC_ERROR_COPY).find((k) => (message ?? "").includes(k))
  return key ? RPC_ERROR_COPY[key] : "Couldn't save the promo code. Please try again."
}
