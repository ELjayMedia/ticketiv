import { describe, expect, it } from "vitest"
import { formatPrice } from "./format"

describe("formatPrice", () => {
  it("converts cents to a grouped SZL price and preserves fractions in decimal mode", () => {
    expect(formatPrice(123_456, "SZL", { decimals: true })).toBe("E1,234.56")
    expect(formatPrice(123_456)).toBe("E1,235")
  })
})
