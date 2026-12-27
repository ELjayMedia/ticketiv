import { describe, expect, it } from "vitest"

import { parsePromoCodeInput, promoRpcErrorCopy, type PromoCodeInput } from "@/lib/promo-codes/organizer"

const base: PromoCodeInput = {
  code: "earlybird",
  discountType: "percent",
  value: "10",
  startsAt: "",
  endsAt: "",
  maxRedemptions: "",
  perUserLimit: "",
}

describe("organiser promo code form (TICK-569)", () => {
  it("upper-cases the code and keeps percent as a percent", () => {
    const r = parsePromoCodeInput(base)
    expect(r).toEqual({
      ok: true,
      value: { code: "EARLYBIRD", discountType: "percent", value: 10, startsAt: null, endsAt: null, maxRedemptions: null, perUserLimit: null },
    })
  })

  it("stores a fixed amount in cents, as checkout reads it", () => {
    const r = parsePromoCodeInput({ ...base, discountType: "fixed", value: "12.50" })
    expect(r.ok && r.value.value).toBe(1250)
  })

  it("rejects bad codes, percentages and limits", () => {
    expect(parsePromoCodeInput({ ...base, code: "ab" }).ok).toBe(false)
    expect(parsePromoCodeInput({ ...base, code: "HAS SPACE" }).ok).toBe(false)
    expect(parsePromoCodeInput({ ...base, value: "0" }).ok).toBe(false)
    expect(parsePromoCodeInput({ ...base, value: "101" }).ok).toBe(false)
    expect(parsePromoCodeInput({ ...base, maxRedemptions: "0" }).ok).toBe(false)
    expect(parsePromoCodeInput({ ...base, perUserLimit: "1.5" }).ok).toBe(false)
  })

  it("needs the end after the start", () => {
    const r = parsePromoCodeInput({ ...base, startsAt: "2027-02-20T10:00", endsAt: "2027-02-19T10:00" })
    expect(r.ok).toBe(false)
  })

  it("turns database errors into plain copy", () => {
    expect(promoRpcErrorCopy("code_taken")).toMatch(/already has a code/)
    expect(promoRpcErrorCopy("something else")).toMatch(/Couldn't save/)
  })
})
