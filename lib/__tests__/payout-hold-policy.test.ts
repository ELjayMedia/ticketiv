import { describe, expect, it } from "vitest"

import {
  formatHoldBps,
  heldCents,
  moneyInputToCents,
  payoutHoldSourceLabel,
  percentInputToBps,
} from "@/lib/payouts/hold-policy"
import {
  describeRefundShortfall,
  isRefundFundingShortfallError,
  parseRefundFundingCheck,
  RefundFundingShortfallError,
} from "@/lib/payments/refund-funding"

describe("TICK-540 hold policy helpers", () => {
  it("rounds held money up so no cent is paid out early", () => {
    expect(heldCents(9500, 10000)).toBe(9500)
    expect(heldCents(9500, 4000)).toBe(3800)
    expect(heldCents(9999, 3333)).toBe(3333) // 3332.67 → 3333
    expect(heldCents(9500, 0)).toBe(0)
    expect(heldCents(-500, 10000)).toBe(0)
  })

  it("parses owner percentages and amounts strictly", () => {
    expect(percentInputToBps("100", "Hold")).toBe(10000)
    expect(percentInputToBps("37.5", "Hold")).toBe(3750)
    expect(percentInputToBps("0", "Hold")).toBe(0)
    expect(() => percentInputToBps("101", "Hold")).toThrow(/between 0% and 100%/)
    expect(() => percentInputToBps("-1", "Hold")).toThrow()
    expect(() => percentInputToBps("12.345", "Hold")).toThrow()
    expect(moneyInputToCents("2.50", "Min")).toBe(250)
    expect(moneyInputToCents("20000", "Min")).toBe(2000000)
    expect(() => moneyInputToCents("2.505", "Min")).toThrow()
  })

  it("labels every hold source", () => {
    expect(payoutHoldSourceLabel("first_time")).toMatch(/First-time/)
    expect(payoutHoldSourceLabel("cancelled")).toMatch(/no-show/)
    expect(payoutHoldSourceLabel("something_new")).toMatch(/Default/)
    expect(formatHoldBps(10000)).toBe("100%")
    expect(formatHoldBps(3750)).toBe("37.5%")
    expect(formatHoldBps(null)).toBe("—")
  })
})

describe("TICK-540 refund funding", () => {
  const raw = {
    ok: false,
    refund_id: "r1",
    org_id: "o1",
    event_id: "e1",
    currency: "SZL",
    refund_amount_cents: 10000,
    face_value_remaining_cents: 10000,
    promoter_funds_cents: 9500,
    covered_from_event_cents: 9500,
    covered_from_other_cents: 0,
    covered_cents: 9500,
    shortfall_cents: 500,
    owner_released: false,
  }

  it("parses the database result", () => {
    const check = parseRefundFundingCheck(raw)
    expect(check.ok).toBe(false)
    expect(check.coveredCents).toBe(9500)
    expect(check.shortfallCents).toBe(500)
    expect(check.ownerReleased).toBe(false)
  })

  it("treats anything malformed as not ok", () => {
    expect(parseRefundFundingCheck(null).ok).toBe(false)
    expect(parseRefundFundingCheck({ ok: "true" }).ok).toBe(false)
    expect(parseRefundFundingCheck([raw]).ok).toBe(false)
  })

  it("explains the shortfall and that the refund was not sent", () => {
    const text = describeRefundShortfall(parseRefundFundingCheck(raw))
    expect(text).toContain("SZL 95.00")
    expect(text).toContain("SZL 100.00")
    expect(text).toContain("SZL 5.00")
    expect(text).toContain("not sent")
  })

  it("recognises its error across module boundaries", () => {
    const error = new RefundFundingShortfallError(parseRefundFundingCheck(raw))
    expect(isRefundFundingShortfallError(error)).toBe(true)
    expect(error.check.shortfallCents).toBe(500)
    expect(isRefundFundingShortfallError(new Error("other"))).toBe(false)
  })
})
