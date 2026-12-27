import { beforeEach, describe, expect, it, vi } from "vitest"

const captureMessage = vi.hoisted(() => vi.fn())
vi.mock("@sentry/nextjs", () => ({ captureMessage }))

import {
  isHeldForRefund,
  isSoldOutBeforePaymentError,
  reportPaymentHeldForRefund,
} from "@/lib/payments/held-for-refund"

function clientWithOrderStatus(status: string | null) {
  const from = vi.fn(() => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: status ? { status } : null, error: null }),
    }
    return query
  })
  return { from }
}

describe("held-for-refund helpers (TICK-546)", () => {
  beforeEach(() => captureMessage.mockReset())

  it("treats a completion that issued tickets as normal, without reading the order", async () => {
    const client = clientWithOrderStatus("failed")
    await expect(isHeldForRefund(client, "order-1", 2)).resolves.toBe(false)
    expect(client.from).not.toHaveBeenCalled()
  })

  it("flags a completion that issued nothing and closed the order", async () => {
    await expect(isHeldForRefund(clientWithOrderStatus("failed"), "order-1", 0)).resolves.toBe(true)
  })

  it("does not flag a paid order with nothing left to issue", async () => {
    await expect(isHeldForRefund(clientWithOrderStatus("paid"), "order-1", 0)).resolves.toBe(false)
  })

  it("recognises the database's sold-out refusal", () => {
    expect(isSoldOutBeforePaymentError({ message: "sold_out_before_payment" })).toBe(true)
    expect(isSoldOutBeforePaymentError({ message: "duplicate key value" })).toBe(false)
    expect(isSoldOutBeforePaymentError(null)).toBe(false)
  })

  it("raises an error-level alert so the payment gets refunded", () => {
    reportPaymentHeldForRefund({ orderId: "order-1", paymentId: "pay-1", provider: "momo" })
    expect(captureMessage).toHaveBeenCalledWith(
      expect.stringContaining("held for refund"),
      expect.objectContaining({ level: "error", tags: expect.objectContaining({ reason: "sold_out_after_hold" }) }),
    )
  })
})
