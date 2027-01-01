import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({
  attempts: [] as { ext_ref: string }[],
  paymentUpdate: vi.fn(),
  rpc: vi.fn(),
  verify: vi.fn(),
}))

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }))
vi.mock("@/lib/notifications/ticket-delivery", () => ({ deliverTicketsForOrder: vi.fn() }))
vi.mock("@/lib/payments/paystack-config", () => ({ verifyPaystackTransaction: f.verify }))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: f.rpc,
    from: (table: string) => {
      const row = table === "payments"
        ? { id: "payment-1", order_id: "order-1", status: "pending", amount_cents: 1260, currency: "ZAR", ext_payment_id: null, payload: { kind: "resale_checkout", listing_id: "listing-1" } }
        : { id: "order-1", buyer_id: "buyer-1", total_cents: 1260, currency: "ZAR" }
      const query: Record<string, unknown> = {}
      for (const method of ["select", "eq", "not", "order", "limit"]) query[method] = () => query
      query.maybeSingle = async () => ({ data: row, error: null })
      query.returns = async () => ({ data: f.attempts, error: null })
      query.update = (patch: unknown) => {
        f.paymentUpdate(patch)
        return { eq: async () => ({ error: null }) }
      }
      return query
    },
  }),
}))

import { completeSpecialCheckoutForBuyer } from "@/lib/payments/special-checkout"

const complete = () =>
  completeSpecialCheckoutForBuyer({
    paymentId: "payment-1", buyerId: "buyer-1", expectedKind: "resale_checkout", expectedSubjectId: "listing-1",
  })
const transaction = (reference: string, status: string, amountCents = 1260) => ({ status, reference, amountCents, currency: "ZAR", raw: {} })

beforeEach(() => {
  vi.resetAllMocks()
  f.attempts = [{ ext_ref: "newest" }, { ext_ref: "older" }]
  f.rpc.mockResolvedValue({ data: [{ buyer_order_id: "order-1" }], error: null })
})

describe("a buyer confirming a special checkout after several attempts", () => {
  it("finds the payment made on an earlier attempt", async () => {
    f.verify.mockImplementation(async (ref: string) => transaction(ref, ref === "older" ? "success" : "abandoned"))
    await expect(complete()).resolves.toMatchObject({ ok: true, orderId: "order-1" })
    expect(f.paymentUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded", ext_payment_id: "older" }))
  })

  it("completes nothing when no attempt was paid", async () => {
    f.verify.mockImplementation(async (ref: string) => transaction(ref, "abandoned"))
    await expect(complete()).resolves.toEqual({ ok: false, reason: "not_successful" })
    expect(f.paymentUpdate).not.toHaveBeenCalled()
    expect(f.rpc).not.toHaveBeenCalled()
  })

  it("stops at a paid attempt with the wrong amount", async () => {
    f.verify.mockImplementation(async (ref: string) => transaction(ref, "success", 100))
    await expect(complete()).resolves.toEqual({ ok: false, reason: "mismatch" })
    expect(f.verify).toHaveBeenCalledTimes(1)
    expect(f.rpc).not.toHaveBeenCalled()
  })
})
