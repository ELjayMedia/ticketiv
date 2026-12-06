import { describe, expect, it } from "vitest"

import { assertPaystackCheckoutAmount } from "../paystack-checkout-amount"

describe("Paystack checkout amount", () => {
  it("keeps zero-total orders out of paid checkout", () => {
    expect(() => assertPaystackCheckoutAmount(0, "ZAR")).toThrow(/No payment is due/)
  })

  it.each([-1, 100.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid integer amount %s", (amount) => {
    expect(() => assertPaystackCheckoutAmount(amount, "ZAR")).toThrow(/total is invalid/)
  })

  it.each([
    ["GHS", 10], ["KES", 300], ["NGN", 5000], ["USD", 200], ["XOF", 1], ["ZAR", 100],
  ] as const)("uses the correct minor-unit minimum for %s", (currency, minimum) => {
    expect(() => assertPaystackCheckoutAmount(minimum, currency)).not.toThrow()
    if (minimum > 1) {
      expect(() => assertPaystackCheckoutAmount(minimum - 1, currency)).toThrow(/must be at least/)
    }
  })

  it("accepts a normal ZAR order without rescaling", () => {
    expect(() => assertPaystackCheckoutAmount(45_000, "ZAR")).not.toThrow()
  })
})
