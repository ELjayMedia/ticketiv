import "server-only"

import {
  buildEljayChargeBody,
  evaluateEljayPaymentsConfig,
  type EljayCharge,
  type EljayChargeOrder,
  type EljayPaymentsConfig,
  type EljayProvider,
} from "@/lib/payments/eljay-payments-core"

export function getEljayPaymentsConfig(): EljayPaymentsConfig {
  return evaluateEljayPaymentsConfig({
    enabled: process.env.ELJAY_PAYMENTS_ENABLED,
    baseUrl: process.env.ELJAY_PAYMENTS_URL,
    appKey: process.env.ELJAY_PAYMENTS_APP_KEY,
    notifySecret: process.env.ELJAY_PAYMENTS_NOTIFY_SECRET,
    deploymentEnv: process.env.DEPLOYMENT_ENV ?? process.env.NODE_ENV,
    productionEnabled: process.env.ELJAY_PAYMENTS_PRODUCTION_ENABLED,
  })
}

async function eljayRequest(config: EljayPaymentsConfig, path: string, init: RequestInit = {}) {
  let response: Response
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${config.appKey}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      cache: "no-store",
    })
  } catch {
    throw new Error("Unable to reach EljayPayments")
  }
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok || !payload) {
    const message = payload && typeof payload.message === "string" ? payload.message : ""
    throw new Error(message || `EljayPayments answered HTTP ${response.status}`)
  }
  return payload
}

/**
 * Start a checkout through EljayPayments. The Idempotency-Key is the payment
 * attempt's own reference, so a retried request returns the same charge.
 */
export async function createEljayCharge(input: {
  order: EljayChargeOrder
  provider: EljayProvider
  callbackUrl: string
  idempotencyKey: string
}): Promise<EljayCharge> {
  const config = getEljayPaymentsConfig()
  if (!config.enabled) throw new Error(`EljayPayments is not configured: ${config.problems.join(" ")}`)
  const charge = (await eljayRequest(config, "/v1/charges", {
    method: "POST",
    headers: { "Idempotency-Key": input.idempotencyKey.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 100) },
    body: JSON.stringify(buildEljayChargeBody(input.order, input.provider, input.callbackUrl)),
  })) as unknown as EljayCharge
  if (!charge.id || charge.status !== "pending") {
    throw new Error("EljayPayments did not start the checkout")
  }
  return charge
}

/** Read one of Ticketiv's charges back from EljayPayments (never trust the message alone). */
export async function getEljayCharge(chargeId: string): Promise<EljayCharge> {
  const config = getEljayPaymentsConfig()
  if (!config.enabled) throw new Error(`EljayPayments is not configured: ${config.problems.join(" ")}`)
  return (await eljayRequest(config, `/v1/charges/${encodeURIComponent(chargeId)}`)) as unknown as EljayCharge
}

export interface EljayPayout {
  id: string
  status: string
  amount_minor: number
  fee_minor: number
  currency: string
  reason: string | null
}

/** Organiser payouts through EljayPayments (TICK-572), off unless this is true too. */
export function eljayPayoutsEnabled(): boolean {
  return getEljayPaymentsConfig().enabled && (process.env.ELJAY_PAYMENTS_PAYOUTS_ENABLED ?? "").trim().toLowerCase() === "true"
}

export class EljayRequestError extends Error {
  constructor(message: string, readonly definite: boolean) {
    super(message)
  }
}

async function eljayWrite(path: string, idempotencyKey: string, body: Record<string, unknown>) {
  const config = getEljayPaymentsConfig()
  if (!config.enabled) throw new EljayRequestError(`EljayPayments is not configured: ${config.problems.join(" ")}`, true)
  let response: Response
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${config.appKey}`,
        "content-type": "application/json",
        "Idempotency-Key": idempotencyKey.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 100),
      },
      body: JSON.stringify(body),
      cache: "no-store",
    })
  } catch {
    throw new EljayRequestError("Unable to reach EljayPayments", false)
  }
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok || !payload) {
    const message = payload && typeof payload.message === "string" ? payload.message : `EljayPayments answered HTTP ${response.status}`
    // 5xx and timeouts may still have gone through; 4xx were refused.
    throw new EljayRequestError(message, response.status >= 400 && response.status < 500)
  }
  return payload
}

/**
 * Ask EljayPayments to send an organiser payout. amountCents is what reaches
 * the organiser; feeCents is Ticketiv's own payout fee (E35, TICK-350), sent so
 * EljayPayments doesn't add a second one.
 */
export async function requestEljayPayout(input: {
  idempotencyKey: string
  orgId: string
  amountCents: number
  feeCents: number
  provider: string
  accountNumber: string
}): Promise<EljayPayout> {
  return (await eljayWrite("/v1/payouts", input.idempotencyKey, {
    payee_reference: `org_${input.orgId}`.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 100),
    amount_minor: input.amountCents,
    fee_minor: input.feeCents,
    currency: "SZL",
    destination: { provider: input.provider, account_number: input.accountNumber },
  })) as unknown as EljayPayout
}

export async function getEljayPayout(payoutId: string): Promise<EljayPayout> {
  const config = getEljayPaymentsConfig()
  if (!config.enabled) throw new Error(`EljayPayments is not configured: ${config.problems.join(" ")}`)
  return (await eljayRequest(config, `/v1/payouts/${encodeURIComponent(payoutId)}`)) as unknown as EljayPayout
}

/** Refund part or all of an EljayPayments charge; returns Paystack's refund id. */
export async function refundEljayCharge(input: {
  chargeId: string
  amountCents: number
  idempotencyKey: string
}): Promise<{ id: string; processor_refund_id: string | null; status: string }> {
  return (await eljayWrite(`/v1/charges/${encodeURIComponent(input.chargeId)}/refunds`, input.idempotencyKey, {
    amount_minor: input.amountCents,
  })) as unknown as { id: string; processor_refund_id: string | null; status: string }
}
