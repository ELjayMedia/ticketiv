import { describe, expect, it } from "vitest"

import {
  formatPlatformFeeRate,
  organizerNetPerTicketCents,
  rateFromSettingRow,
  ticketFeeCents,
  type PlatformFeeRate,
} from "@/lib/fees/platform-fee"

const rate: PlatformFeeRate = { percentBps: 500, fixedPerTicketCents: 200, minPerTicketCents: 0, currency: "SZL" }

describe("platform fee math (mirrors app.recompute_order_totals)", () => {
  it("charges percent of the ticket plus the fixed amount", () => {
    // Verified against production in a rolled-back order: 2 × E250 → E29.00.
    expect(ticketFeeCents(25000, rate)).toBe(1450)
    expect(2 * ticketFeeCents(25000, rate)).toBe(2900)
    expect(organizerNetPerTicketCents(25000, rate)).toBe(23550)
  })

  it("never charges free tickets", () => {
    expect(ticketFeeCents(0, rate)).toBe(0)
  })

  it("caps the fee at the ticket price", () => {
    expect(ticketFeeCents(150, rate)).toBe(150)
    expect(organizerNetPerTicketCents(150, rate)).toBe(0)
  })

  it("rounds the percentage part to the nearest cent", () => {
    expect(ticketFeeCents(1999, { ...rate, fixedPerTicketCents: 0 })).toBe(100) // 99.95 → 100
  })

  it("is zero when no fee is set", () => {
    expect(ticketFeeCents(25000, rateFromSettingRow(null))).toBe(0)
  })

  it("describes the rate in words", () => {
    expect(formatPlatformFeeRate(rate)).toMatch(/^5% \+ .*2\.00 per ticket$/)
    expect(formatPlatformFeeRate({ ...rate, fixedPerTicketCents: 0 })).toBe("5% per ticket")
    expect(formatPlatformFeeRate({ ...rate, percentBps: 250, fixedPerTicketCents: 0 })).toBe("2.5% per ticket")
    expect(formatPlatformFeeRate({ ...rate, percentBps: 0, fixedPerTicketCents: 0 })).toBe("No fee")
  })

  it("TICK-539: charges at least the minimum per paid ticket", () => {
    // Owner rule 22 Dec 2026: fee = max(percentage fee, E2.50).
    const launch: PlatformFeeRate = { percentBps: 500, fixedPerTicketCents: 0, minPerTicketCents: 250, currency: "SZL" }
    expect(ticketFeeCents(2000, launch)).toBe(250) // 5% of E20 is E1 → E2.50
    expect(ticketFeeCents(5000, launch)).toBe(250) // 5% of E50 is exactly E2.50
    expect(ticketFeeCents(10000, launch)).toBe(500) // 5% of E100 is E5 → percentage wins
    expect(organizerNetPerTicketCents(2000, launch)).toBe(1750)
  })

  it("TICK-539: the minimum never exceeds the ticket price, and free tickets still pay nothing", () => {
    const launch: PlatformFeeRate = { percentBps: 500, fixedPerTicketCents: 0, minPerTicketCents: 250, currency: "SZL" }
    expect(ticketFeeCents(200, launch)).toBe(200)
    expect(organizerNetPerTicketCents(200, launch)).toBe(0)
    expect(ticketFeeCents(0, launch)).toBe(0)
  })

  it("TICK-539: the minimum applies after the fixed part", () => {
    expect(ticketFeeCents(1000, { ...rate, minPerTicketCents: 250 })).toBe(250) // 50 + 200 = 250
    expect(ticketFeeCents(1000, { ...rate, minPerTicketCents: 300 })).toBe(300)
  })

  it("TICK-539: reads the minimum from the settings row, defaulting to none", () => {
    expect(
      rateFromSettingRow({ percent_bps: 500, fixed_per_ticket_cents: 0, min_per_ticket_cents: 250, currency: "SZL" })
        .minPerTicketCents,
    ).toBe(250)
    expect(rateFromSettingRow({ percent_bps: 500, fixed_per_ticket_cents: 0, currency: "SZL" }).minPerTicketCents).toBe(0)
  })

  it("TICK-539: describes the minimum", () => {
    const launch: PlatformFeeRate = { percentBps: 500, fixedPerTicketCents: 0, minPerTicketCents: 250, currency: "SZL" }
    expect(formatPlatformFeeRate(launch)).toMatch(/^5% per ticket \(min .*2\.50\)$/)
    expect(formatPlatformFeeRate({ ...launch, percentBps: 0 })).toMatch(/^.*2\.50 per ticket$/)
    // A minimum covered by the fixed part is not repeated.
    expect(formatPlatformFeeRate({ ...rate, minPerTicketCents: 150 })).toMatch(/^5% \+ .*2\.00 per ticket$/)
  })
})
