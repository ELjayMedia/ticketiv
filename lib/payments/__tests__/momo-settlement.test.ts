import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  attempt: { status: "pending", payload: { amount_cents: 15000 } } as { status: string; payload: Record<string, unknown> },
  order: { id: "order-1", status: "pending", total_cents: 15000, currency: "SZL" },
  collection: { status: "SUCCESSFUL", amount: "150", currency: "SZL", externalId: "order-1", financialTransactionId: "ft-1" },
  complete: vi.fn(),
  fail: vi.fn(),
  captureMessage: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@sentry/nextjs", () => ({ captureMessage: state.captureMessage }))
vi.mock("@/lib/payments", () => ({
  completeVerifiedPayment: state.complete,
  failPaymentAttempt: state.fail,
}))
vi.mock("@/lib/payments/momo", () => ({
  getMomoCollection: vi.fn(async () => state.collection),
}))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const row = table === "payment_attempts" ? state.attempt : state.order
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: row, error: null }),
      }
      return query
    },
  }),
}))

import { settleMomoCollection } from "@/lib/payments/momo-settlement"

describe("settleMomoCollection", () => {
  beforeEach(() => {
    state.attempt = { status: "pending", payload: { amount_cents: 15000 } }
    state.order = { id: "order-1", status: "pending", total_cents: 15000, currency: "SZL" }
    state.collection = { status: "SUCCESSFUL", amount: "150", currency: "SZL", externalId: "order-1", financialTransactionId: "ft-1" }
    state.complete.mockReset().mockResolvedValue({})
    state.fail.mockReset().mockResolvedValue({ ok: true })
    state.captureMessage.mockReset()
  })

  it("settles a full SZL collection, passing MoMo's own amount to the completion RPC", async () => {
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "poll" })).resolves.toBe("SUCCESSFUL")
    expect(state.complete).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: "order-1", provider: "momo", extPaymentId: "ref-1", providerAmountCents: 15000, providerCurrency: "SZL" }),
    )
  })

  it("never settles a short payment, closes the attempt and alerts", async () => {
    state.collection = { ...state.collection, amount: "1" }
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "callback" })).resolves.toBe("REVIEW")
    expect(state.complete).not.toHaveBeenCalled()
    expect(state.fail).toHaveBeenCalledWith(
      "order-1",
      "momo",
      "ref-1",
      expect.objectContaining({ amount_cents: 15000, verification: expect.objectContaining({ decision: "amount_mismatch" }) }),
    )
    expect(state.captureMessage).toHaveBeenCalled()
  })

  it("never settles when the order grew after the MoMo prompt was sent", async () => {
    state.order = { ...state.order, total_cents: 30000 }
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "poll" })).resolves.toBe("REVIEW")
    expect(state.complete).not.toHaveBeenCalled()
  })

  it("is idempotent for an order that is already paid", async () => {
    state.order = { ...state.order, status: "paid" }
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "poll" })).resolves.toBe("SUCCESSFUL")
    expect(state.complete).not.toHaveBeenCalled()
  })

  it("stays pending while MoMo is still waiting for the buyer", async () => {
    state.collection = { ...state.collection, status: "PENDING" }
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "poll" })).resolves.toBe("PENDING")
    expect(state.complete).not.toHaveBeenCalled()
  })

  it("closes the attempt when MoMo reports FAILED", async () => {
    state.collection = { ...state.collection, status: "FAILED" }
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "callback" })).resolves.toBe("FAILED")
    expect(state.fail).toHaveBeenCalledWith("order-1", "momo", "ref-1")
  })

  it("reports SOLD_OUT when the show filled up before the money arrived (TICK-546)", async () => {
    state.complete.mockResolvedValue({ heldForRefund: true, issuedItemCount: 0, alreadyCompleted: false })
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "poll" })).resolves.toBe("SOLD_OUT")
    expect(state.complete).toHaveBeenCalledTimes(1)
  })

  it("keeps answering SOLD_OUT for a payment already held for refund", async () => {
    state.attempt = { ...state.attempt, status: "succeeded" }
    state.order = { ...state.order, status: "failed" }
    await expect(settleMomoCollection({ orderId: "order-1", referenceId: "ref-1", via: "callback" })).resolves.toBe("SOLD_OUT")
    expect(state.complete).not.toHaveBeenCalled()
  })
})
