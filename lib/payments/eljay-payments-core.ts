import { createHmac, timingSafeEqual } from "crypto"

/**
 * TICK-572: Ticketiv checkout through EljayPayments, EljayMedia's shared
 * payments service (infrastructure services/eljay-payments). Pure helpers, no
 * network: config, the charge body, and the check on EljayPayments' signed
 * messages.
 *
 * Lethu, 28 Dec 2026: organiser balances stay in Ticketiv (show-end rule and
 * payout screen unchanged). EljayPayments only takes the payment. Ticketiv
 * still sends the organiser's share and its platform fee, so EljayPayments'
 * own ledger shows what EljayMedia holds for whom.
 *
 * Off unless ELJAY_PAYMENTS_ENABLED=true, and refused in production until
 * ELJAY_PAYMENTS_PRODUCTION_ENABLED=true is also set.
 */

export const ELJAY_SIGNATURE_WINDOW_SECONDS = 600
export const ELJAY_CHARGE_ID = /^ejp_[0-9a-f]{24}$/
export const ELJAY_PROVIDERS = ["paystack", "deltapay"] as const
export type EljayProvider = (typeof ELJAY_PROVIDERS)[number]

export interface EljayPaymentsConfig {
  enabled: boolean
  baseUrl: string | null
  appKey: string | null
  notifySecret: string | null
  problems: string[]
}

export function evaluateEljayPaymentsConfig(env: {
  enabled?: string
  baseUrl?: string
  appKey?: string
  notifySecret?: string
  deploymentEnv?: string
  productionEnabled?: string
}): EljayPaymentsConfig {
  const problems: string[] = []
  const on = (env.enabled ?? "").trim().toLowerCase() === "true"
  const baseUrl = (env.baseUrl ?? "").trim().replace(/\/+$/, "") || null
  const appKey = (env.appKey ?? "").trim() || null
  const notifySecret = (env.notifySecret ?? "").trim() || null
  if (!on) problems.push("ELJAY_PAYMENTS_ENABLED is not true")
  if (!baseUrl) problems.push("ELJAY_PAYMENTS_URL is not set")
  else if (!/^https:\/\//.test(baseUrl)) problems.push("ELJAY_PAYMENTS_URL must use https")
  if (!appKey) problems.push("ELJAY_PAYMENTS_APP_KEY is not set")
  if (!notifySecret) problems.push("ELJAY_PAYMENTS_NOTIFY_SECRET is not set")
  const deployment = (env.deploymentEnv ?? "").trim().toLowerCase()
  if (deployment === "production" && (env.productionEnabled ?? "").trim().toLowerCase() !== "true") {
    problems.push("EljayPayments checkout is UAT-only until ELJAY_PAYMENTS_PRODUCTION_ENABLED=true")
  }
  return { enabled: problems.length === 0, baseUrl, appKey, notifySecret, problems }
}

export function isEljayChargeReference(reference: unknown): reference is string {
  return typeof reference === "string" && ELJAY_CHARGE_ID.test(reference)
}

/**
 * A Paystack event about one of EljayPayments' own charges: its reference is an
 * EljayPayments charge id and it names no Ticketiv order.
 */
export function isEljayPaystackEvent(payload: { data?: Record<string, any> | null } | null | undefined): boolean {
  const data = payload?.data ?? {}
  if (data?.metadata?.order_id) return false
  const reference = data?.reference ?? data?.transaction_reference ?? data?.transaction?.reference
  return isEljayChargeReference(reference) || typeof data?.metadata?.eljay_charge_id === "string"
}

export function isEljayProvider(provider: string): provider is EljayProvider {
  return (ELJAY_PROVIDERS as readonly string[]).includes(provider)
}

export interface EljayChargeOrder {
  id: string
  org_id: string
  total_cents: number
  currency: string
  organizer_net_cents?: number | null
  buyer_email?: string | null
  email?: string | null
}

/**
 * What Ticketiv asks EljayPayments for. The organiser's share is the order's
 * organizer_net_cents; the rest of what the buyer pays is Ticketiv's fee.
 */
export function buildEljayChargeBody(order: EljayChargeOrder, provider: EljayProvider, callbackUrl: string) {
  if (!Number.isSafeInteger(order.total_cents) || order.total_cents <= 0) {
    throw new Error("EljayPayments needs a positive whole amount in cents")
  }
  const net = Number.isSafeInteger(order.organizer_net_cents)
    ? Math.min(Math.max(order.organizer_net_cents as number, 0), order.total_cents)
    : order.total_cents
  const body: Record<string, unknown> = {
    processor: provider,
    amount_minor: order.total_cents,
    currency: order.currency.toUpperCase(),
    app_reference: `order_${order.id}`.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 100),
    callback_url: callbackUrl,
    description: `Ticketiv order ${order.id}`.slice(0, 120),
    payee: { reference: `org_${order.org_id}`.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 100), platform_fee_minor: order.total_cents - net },
  }
  if (provider === "paystack") {
    const email = order.buyer_email ?? order.email
    if (!email) throw new Error("Order is missing buyer email")
    body.email = email
  }
  return body
}

/** X-Eljay-Signature = hex HMAC-SHA256 of `${timestamp}.${body}` with the notify secret. */
export function signEljayMessage(secret: string, timestamp: string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")
}

export function verifyEljaySignature(input: {
  secret: string | null
  timestamp: string | null
  signature: string | null
  rawBody: string
  nowSeconds?: number
}): boolean {
  const { secret, timestamp, signature, rawBody } = input
  if (!secret || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false
  }
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  if (Math.abs(now - Number(timestamp)) > ELJAY_SIGNATURE_WINDOW_SECONDS) return false
  const expected = Buffer.from(signEljayMessage(secret, timestamp, rawBody), "hex")
  const given = Buffer.from(signature.toLowerCase(), "hex")
  return expected.length === given.length && timingSafeEqual(expected, given)
}

export interface EljayCharge {
  id: string
  status: string
  processor: string
  amount_minor: number
  currency: string
  app_reference: string
  authorization_url: string | null
}

/** A charge EljayPayments reports as paid, for the same amount and currency as the order. */
export function eljayChargeSettles(charge: EljayCharge, order: { total_cents: number; currency: string }): boolean {
  return (
    charge.status === "paid" &&
    charge.amount_minor === order.total_cents &&
    charge.currency.toUpperCase() === order.currency.toUpperCase()
  )
}

/**
 * EljayPayments' payout status in DeltaPay's words, which Ticketiv's payout
 * update already reads. needs_review gives null: a person looks at it.
 */
export function eljayPayoutTransactionStatus(status: string): string | null {
  if (status === "paid") return "succeeded"
  if (status === "failed") return "failed"
  if (status === "requested" || status === "processing" || status === "unknown") return "pending"
  return null
}
