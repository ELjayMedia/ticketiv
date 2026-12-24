import { describe, expect, it } from "vitest"

import { evaluateMomoCollection, evaluateMomoOutcome, momoAmountToCents } from "@/lib/payments/momo-status"

describe("evaluateMomoOutcome", () => {
  it("short-circuits already-succeeded attempts (idempotent)", () => {
    expect(evaluateMomoOutcome({ momoStatus: "SUCCESSFUL", attemptStatus: "succeeded", orderStatus: "pending" })).toBe("already_settled")
  })

  it("short-circuits already-paid orders (idempotent across poll + callback)", () => {
    expect(evaluateMomoOutcome({ momoStatus: "PENDING", attemptStatus: "pending", orderStatus: "paid" })).toBe("already_settled")
  })

  it("returns failed for an attempt already marked failed", () => {
    expect(evaluateMomoOutcome({ momoStatus: "PENDING", attemptStatus: "failed", orderStatus: "pending" })).toBe("failed")
  })

  it("settles on SUCCESSFUL + pending", () => {
    expect(evaluateMomoOutcome({ momoStatus: "SUCCESSFUL", attemptStatus: "pending", orderStatus: "pending" })).toBe("settled")
  })

  it("fails on FAILED", () => {
    expect(evaluateMomoOutcome({ momoStatus: "FAILED", attemptStatus: "pending", orderStatus: "pending" })).toBe("failed")
  })

  it("stays pending while MoMo is still PENDING", () => {
    expect(evaluateMomoOutcome({ momoStatus: "PENDING", attemptStatus: "pending", orderStatus: "pending" })).toBe("pending")
  })
})

describe("momoAmountToCents", () => {
  it("reads whole and two-decimal Lilangeni strings", () => {
    expect(momoAmountToCents("150")).toBe(15000)
    expect(momoAmountToCents("150.00")).toBe(15000)
    expect(momoAmountToCents(" 75.5 ")).toBe(7550)
  })

  it("rejects anything that is not a clean amount", () => {
    for (const bad of [null, undefined, "", "-10", "1e3", "abc", "10.123"]) {
      expect(momoAmountToCents(bad as string | null | undefined)).toBeNull()
    }
  })
})

describe("evaluateMomoCollection", () => {
  const base = { amount: "150", currency: "SZL", externalId: "order-1", orderId: "order-1", expectedAmountCents: 15000, attemptAmountCents: 15000 }

  it("proceeds when MoMo collected the full total in SZL for this order", () => {
    expect(evaluateMomoCollection(base)).toBe("proceed")
  })

  it("refuses a collection smaller than the order total", () => {
    expect(evaluateMomoCollection({ ...base, amount: "1" })).toBe("amount_mismatch")
  })

  it("refuses when the order total changed after the attempt was made", () => {
    expect(evaluateMomoCollection({ ...base, expectedAmountCents: 30000, amount: "150" })).toBe("amount_mismatch")
    expect(evaluateMomoCollection({ ...base, attemptAmountCents: 30000 })).toBe("amount_mismatch")
  })

  it("refuses a missing or unreadable amount", () => {
    expect(evaluateMomoCollection({ ...base, amount: null })).toBe("amount_mismatch")
  })

  it("refuses another currency or a missing one", () => {
    expect(evaluateMomoCollection({ ...base, currency: "EUR" })).toBe("currency_mismatch")
    expect(evaluateMomoCollection({ ...base, currency: null })).toBe("currency_mismatch")
  })

  it("refuses a collection that names another order", () => {
    expect(evaluateMomoCollection({ ...base, externalId: "order-2" })).toBe("order_mismatch")
  })
})
