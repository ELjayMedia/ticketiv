import { describe, expect, it } from "vitest"

import { priceInputToCents } from "@/components/organizer/ticket-fee-preview"
import { organizerNetPerTicketCents, ticketFeeCents, type PlatformFeeRate } from "@/lib/fees/platform-fee"

// TICK-568 — the decided rate: max(6.5%, E2.50) per paid ticket.
const decided: PlatformFeeRate = { percentBps: 650, fixedPerTicketCents: 0, minPerTicketCents: 250, currency: "SZL" }

describe("ticket type form fee preview (TICK-568)", () => {
  it("reads the price field as cents", () => {
    expect(priceInputToCents("100")).toBe(10000)
    expect(priceInputToCents("99.5")).toBe(9950)
    expect(priceInputToCents("0")).toBe(0)
    expect(priceInputToCents("")).toBeNull()
    expect(priceInputToCents("-1")).toBeNull()
    expect(priceInputToCents("abc")).toBeNull()
  })

  it("quotes E100 → fee E6.50, organiser receives E93.50", () => {
    const cents = priceInputToCents("100")!
    expect(ticketFeeCents(cents, decided)).toBe(650)
    expect(organizerNetPerTicketCents(cents, decided)).toBe(9350)
  })

  it("applies the E2.50 floor on cheap tickets", () => {
    const cents = priceInputToCents("20")!
    expect(ticketFeeCents(cents, decided)).toBe(250)
    expect(organizerNetPerTicketCents(cents, decided)).toBe(1750)
  })
})
