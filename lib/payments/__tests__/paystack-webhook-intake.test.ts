import { createHmac } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

const fixture = vi.hoisted(() => ({
  secret: "isolated-unit-test-only-key",
  reads: vi.fn(),
  settle: vi.fn(),
  notification: vi.fn(),
  drain: vi.fn(),
}))

vi.mock("@/lib/env", () => ({ PAYSTACK_SECRET_KEY: "" }))
vi.mock("@/lib/payments/paystack-config", () => ({
  getPaystackSettings: async () => ({ webhookSecret: fixture.secret }),
}))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: fixture.reads,
    rpc: fixture.settle,
  }),
}))
vi.mock("@/lib/notifications", () => ({ notifyPaymentFailed: fixture.notification }))
vi.mock("@/lib/payments/outbox", () => ({ drainPaymentOutbox: fixture.drain }))
vi.mock("@/lib/payments/paystack-refunds", () => ({ handlePaystackRefundWebhook: vi.fn() }))
vi.mock("@/lib/payments/special-checkout", () => ({ completeSpecialCheckoutFromWebhook: vi.fn() }))
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }))

import { paystackWebhookAdapter } from "@/lib/payments/webhooks/paystack"

const payload = {
  event: "charge.success",
  data: {
    id: 190001,
    status: "success",
    amount: 44900,
    currency: "ZAR",
    reference: "isolated-paystack-fixture",
    metadata: { order_id: "isolated-order" },
  },
}
const rawBody = JSON.stringify(payload, null, 2)
function signature(body = rawBody) {
  return createHmac("sha512", fixture.secret).update(body).digest("hex")
}
function request(header?: string) {
  return new Request("https://unit-test.invalid/payment-webhook", {
    method: "POST",
    body: rawBody,
    headers: { "content-type": "application/json", ...(header ? { "x-paystack-signature": header } : {}) },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("Paystack callback acceptance (isolated)", () => {
  it.each([undefined, "short", "z".repeat(128)])("rejects malformed authentication before any database effect", async (header) => {
    const result = await paystackWebhookAdapter.intake(request(header))
    expect(result).toBeInstanceOf(Response)
    expect((result as Response).status).toBe(401)
    expect(fixture.reads).not.toHaveBeenCalled()
    expect(fixture.settle).not.toHaveBeenCalled()
  })

  it("validates the exact request bytes rather than reserialized JSON", async () => {
    await expect(paystackWebhookAdapter.intake(request(signature()))).resolves.toMatchObject({ eventId: "190001" })
    const rejected = await paystackWebhookAdapter.intake(request(signature(JSON.stringify(payload))))
    expect((rejected as Response).status).toBe(401)
    expect(fixture.reads).not.toHaveBeenCalled()
  })

  it("rejects an authenticated amount mismatch before settlement or delivery", async () => {
    fixture.reads.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: "isolated-order", currency: "ZAR", status: "pending", total_cents: 45000 },
            error: null,
          }),
        }),
      }),
    }))
    const accepted = await paystackWebhookAdapter.intake(request(signature()))
    if (accepted instanceof Response) throw new Error("expected authentic fixture")
    await expect(paystackWebhookAdapter.process(accepted)).rejects.toThrow("does not match order total")
    expect(fixture.settle).not.toHaveBeenCalled()
    expect(fixture.drain).not.toHaveBeenCalled()
    expect(fixture.notification).not.toHaveBeenCalled()
  })
})
