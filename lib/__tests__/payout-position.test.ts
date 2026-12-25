import { describe, expect, it } from "vitest"

import {
  DEFAULT_SETTLEMENT_HOLD_DAYS,
  parsePayoutPosition,
  parsePayoutPositionOverview,
  settlementRuleCopy,
} from "@/lib/payouts/payout-position"

// TICK-540, 23 Dec 2026: settlement counts from the end of the show.

describe("payout position", () => {
  it("reads app.org_payout_position", () => {
    expect(
      parsePayoutPosition({
        available_cents: 9000,
        captured_available_cents: 28000,
        held_until_event_cents: 9500,
        settlement_wait_cents: 9500,
        settlement_hold_days: 10,
        next_payable_at: "2027-01-02T20:00:00+00:00",
      }),
    ).toEqual({
      availableCents: 9000,
      capturedAvailableCents: 28000,
      heldUntilEventCents: 9500,
      settlementWaitCents: 9500,
      settlementHoldDays: 10,
      nextPayableAt: "2027-01-02T20:00:00+00:00",
    })
  })

  it("is safe on missing or bad values", () => {
    const empty = parsePayoutPosition(null)
    expect(empty.availableCents).toBe(0)
    expect(empty.settlementHoldDays).toBe(DEFAULT_SETTLEMENT_HOLD_DAYS)
    expect(parsePayoutPosition({ available_cents: -5, settlement_hold_days: 0 })).toMatchObject({ availableCents: 0, settlementHoldDays: 0 })
  })

  it("maps the queue overview per promoter", () => {
    const map = parsePayoutPositionOverview({ a: { available_cents: 1 }, b: { settlement_wait_cents: 2 } })
    expect(map.get("a")?.availableCents).toBe(1)
    expect(map.get("b")?.settlementWaitCents).toBe(2)
    expect(parsePayoutPositionOverview([]).size).toBe(0)
  })

  it("states the rule from the end of the show", () => {
    expect(settlementRuleCopy(4)).toBe("Payable 4 days after each show ends")
    expect(settlementRuleCopy(1)).toBe("Payable 1 day after each show ends")
    expect(settlementRuleCopy(0)).toBe("Payable once each show has ended")
  })
})
