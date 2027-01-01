import { describe, expect, it } from "vitest"

import {
  buildEljayChargeBody,
  eljayChargeSettles,
  eljayPayoutTransactionStatus,
  evaluateEljayPaymentsConfig,
  isEljayChargeReference,
  isEljayPaystackEvent,
  signEljayMessage,
  verifyEljaySignature,
} from "@/lib/payments/eljay-payments-core"

const ON = {
  enabled: "true",
  baseUrl: "https://payments-uat.eljaymedia.com/",
  appKey: "app-key",
  notifySecret: "notify-secret",
  deploymentEnv: "uat",
}

describe("evaluateEljayPaymentsConfig (TICK-572)", () => {
  it("is off unless switched on and fully set", () => {
    expect(evaluateEljayPaymentsConfig({}).enabled).toBe(false)
    expect(evaluateEljayPaymentsConfig({ ...ON, enabled: "false" }).enabled).toBe(false)
    expect(evaluateEljayPaymentsConfig({ ...ON, appKey: "" }).enabled).toBe(false)
    expect(evaluateEljayPaymentsConfig({ ...ON, baseUrl: "http://payments" }).enabled).toBe(false)
    const config = evaluateEljayPaymentsConfig(ON)
    expect(config).toMatchObject({ enabled: true, baseUrl: "https://payments-uat.eljaymedia.com" })
  })

  it("stays UAT-only until production is switched on on purpose", () => {
    expect(evaluateEljayPaymentsConfig({ ...ON, deploymentEnv: "production" }).enabled).toBe(false)
    expect(
      evaluateEljayPaymentsConfig({ ...ON, deploymentEnv: "production", productionEnabled: "true" }).enabled,
    ).toBe(true)
  })
})

describe("buildEljayChargeBody", () => {
  const order = {
    id: "8f6c1d2e-0000-4000-8000-000000000001",
    org_id: "a1b2c3d4-0000-4000-8000-000000000002",
    total_cents: 15_000,
    currency: "szl",
    organizer_net_cents: 14_025,
    buyer_email: "fan@example.com",
  }

  it("holds the organiser's net for them and the rest as Ticketiv's fee", () => {
    const body = buildEljayChargeBody(order, "paystack", "https://uat.ticketiv.app/orders/x/confirmation")
    expect(body).toMatchObject({
      processor: "paystack",
      amount_minor: 15_000,
      currency: "SZL",
      email: "fan@example.com",
      payee: { reference: `org_${order.org_id}`, platform_fee_minor: 975 },
    })
  })

  it("sends no email for DeltaPay and needs one for Paystack", () => {
    expect(buildEljayChargeBody(order, "deltapay", "https://x/y")).not.toHaveProperty("email")
    expect(() => buildEljayChargeBody({ ...order, buyer_email: null }, "paystack", "https://x/y")).toThrow()
  })

  it("never gives the organiser more than the buyer paid", () => {
    const body = buildEljayChargeBody({ ...order, organizer_net_cents: 99_999 }, "deltapay", "https://x/y")
    expect((body.payee as { platform_fee_minor: number }).platform_fee_minor).toBe(0)
  })
})

describe("verifyEljaySignature", () => {
  const raw = JSON.stringify({ type: "charge.paid", charge_id: "ejp_" + "a".repeat(24) })
  const now = 1_798_400_000
  const ts = String(now)

  it("accepts a fresh, correct signature", () => {
    const signature = signEljayMessage("notify-secret", ts, raw)
    expect(verifyEljaySignature({ secret: "notify-secret", timestamp: ts, signature, rawBody: raw, nowSeconds: now })).toBe(true)
  })

  it("refuses a wrong secret, a changed body or an old message", () => {
    const signature = signEljayMessage("notify-secret", ts, raw)
    expect(verifyEljaySignature({ secret: "other", timestamp: ts, signature, rawBody: raw, nowSeconds: now })).toBe(false)
    expect(verifyEljaySignature({ secret: "notify-secret", timestamp: ts, signature, rawBody: raw + " ", nowSeconds: now })).toBe(false)
    expect(verifyEljaySignature({ secret: "notify-secret", timestamp: ts, signature, rawBody: raw, nowSeconds: now + 601 })).toBe(false)
    expect(verifyEljaySignature({ secret: "notify-secret", timestamp: ts, signature: null, rawBody: raw, nowSeconds: now })).toBe(false)
  })
})

describe("EljayPayments references", () => {
  it("recognises its charge ids only", () => {
    expect(isEljayChargeReference("ejp_" + "0123456789abcdef01234567")).toBe(true)
    expect(isEljayChargeReference("paystack-order-123")).toBe(false)
    expect(isEljayChargeReference(undefined)).toBe(false)
  })

  it("tells EljayPayments' Paystack events from Ticketiv's own", () => {
    expect(isEljayPaystackEvent({ data: { reference: "ejp_" + "f".repeat(24), metadata: { eljay_charge_id: "x" } } })).toBe(true)
    expect(isEljayPaystackEvent({ data: { reference: "paystack-o-1", metadata: { order_id: "o-1" } } })).toBe(false)
    expect(isEljayPaystackEvent({ data: { reference: "ejp_" + "f".repeat(24), metadata: { order_id: "o-1" } } })).toBe(false)
  })

  it("settles only a paid charge for the order's amount and currency", () => {
    const charge = { id: "ejp_x", status: "paid", processor: "paystack", amount_minor: 15_000, currency: "SZL", app_reference: "order_x", authorization_url: null }
    expect(eljayChargeSettles(charge, { total_cents: 15_000, currency: "szl" })).toBe(true)
    expect(eljayChargeSettles({ ...charge, status: "pending" }, { total_cents: 15_000, currency: "SZL" })).toBe(false)
    expect(eljayChargeSettles(charge, { total_cents: 14_000, currency: "SZL" })).toBe(false)
    expect(eljayChargeSettles(charge, { total_cents: 15_000, currency: "ZAR" })).toBe(false)
  })
})

describe("eljayPayoutTransactionStatus", () => {
  it("maps EljayPayments payout states to the payout update's words", () => {
    expect(eljayPayoutTransactionStatus("paid")).toBe("succeeded")
    expect(eljayPayoutTransactionStatus("failed")).toBe("failed")
    expect(eljayPayoutTransactionStatus("processing")).toBe("pending")
    expect(eljayPayoutTransactionStatus("unknown")).toBe("pending")
    expect(eljayPayoutTransactionStatus("needs_review")).toBeNull()
  })
})
