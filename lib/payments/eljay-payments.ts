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
