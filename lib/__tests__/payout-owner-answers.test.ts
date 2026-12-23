import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/payments/refunds", () => ({ initiateRefund: vi.fn() }))

import { dispatchBulkRefunds } from "@/lib/payouts/bulk-refund"
import { describeBulkRefund, settlementDaysInput } from "@/lib/payouts/hold-policy"
import { parseRefundFundingCheck, RefundFundingShortfallError } from "@/lib/payments/refund-funding"

// TICK-540 owner answers (22 Dec 2026): settlement wait input, bulk refund
// dispatch, and the fee gap on the funding check.

const shortCheck = (shortfall: number) =>
  parseRefundFundingCheck({
    ok: false,
    refund_id: "r",
    currency: "SZL",
    refund_amount_cents: 10000,
    covered_cents: 10000 - shortfall,
    shortfall_cents: shortfall,
  })

describe("settlement wait override input (answer 4)", () => {
  it("accepts whole days from 0 to 60", () => {
    expect(settlementDaysInput("0")).toBe(0)
    expect(settlementDaysInput(" 4 ")).toBe(4)
    expect(settlementDaysInput("60")).toBe(60)
  })

  it("rejects fractions, negatives, text and more than 60 days", () => {
    for (const bad of ["1.5", "-1", "abc", "", "61", "100"]) {
      expect(() => settlementDaysInput(bad), bad).toThrow()
    }
  })
})

describe("bulk refund of a cancelled event (answer 5)", () => {
  it("sends each refund through the dispatcher in order, and counts sent, held and failed", async () => {
    const calls: string[] = []
    const initiate = vi.fn(async (id: string) => {
      calls.push(id)
      if (id === "short") throw new RefundFundingShortfallError(shortCheck(7600))
      if (id === "boom") throw new Error("provider down")
      return { ok: true }
    })

    const outcome = await dispatchBulkRefunds(["a", "short", "b", "boom"], initiate)

    expect(calls).toEqual(["a", "short", "b", "boom"])
    expect(outcome).toEqual({ sent: 2, held: 1, failed: 1, heldCents: 7600, errors: ["provider down"] })
    // Never asks the dispatcher to release a shortfall.
    for (const call of initiate.mock.calls) expect(call).toHaveLength(1)
  })

  it("summarises the run for the owner", () => {
    expect(describeBulkRefund({ sent: 3, held: 0, failed: 0, heldCents: 0, errors: [] })).toBe("3 sent")
    expect(describeBulkRefund({ sent: 1, held: 2, failed: 1, heldCents: 500, errors: ["x"] })).toBe(
      "1 sent · 2 not sent: held money short (listed under refund shortfalls) · 1 failed at the provider",
    )
  })
})

describe("fee gap on a full refund (answer 6)", () => {
  it("reads the fee gap the promoter owes, never negative", () => {
    expect(parseRefundFundingCheck({ ok: true, refund_id: "r", fee_gap_cents: 500 }).feeGapCents).toBe(500)
    expect(parseRefundFundingCheck({ ok: true, refund_id: "r" }).feeGapCents).toBe(0)
    expect(parseRefundFundingCheck({ ok: true, refund_id: "r", fee_gap_cents: -3 }).feeGapCents).toBe(0)
  })
})
