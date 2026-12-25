import { describe, expect, it } from "vitest"

import {
  eswatiniDayWindow,
  isCalendarDay,
  railFor,
  signBackoffice,
  sumDailyTotals,
  verifyBackofficeSignature,
} from "../n8n-backoffice-core"

const SECRET = "k".repeat(40)

describe("verifyBackofficeSignature", () => {
  const stamp = "1766556000"
  const good = signBackoffice(SECRET, stamp, "date=2026-12-23")

  it("accepts n8n's signature with or without the sha256= prefix", () => {
    expect(verifyBackofficeSignature(SECRET, stamp, `sha256=${good}`, "date=2026-12-23", 1766556000)).toBe(true)
    expect(verifyBackofficeSignature(SECRET, stamp, good, "date=2026-12-23", 1766556200)).toBe(true)
  })

  it("refuses another date, a stale timestamp, a short secret or junk", () => {
    expect(verifyBackofficeSignature(SECRET, stamp, good, "date=2026-12-24", 1766556000)).toBe(false)
    expect(verifyBackofficeSignature(SECRET, stamp, good, "date=2026-12-23", 1766556301)).toBe(false)
    expect(verifyBackofficeSignature("short", stamp, good, "date=2026-12-23", 1766556000)).toBe(false)
    expect(verifyBackofficeSignature(SECRET, "x", good, "date=2026-12-23", 1766556000)).toBe(false)
    expect(verifyBackofficeSignature(SECRET, stamp, "sha256=zz", "date=2026-12-23", 1766556000)).toBe(false)
  })
})

describe("day handling", () => {
  it("uses the Eswatini calendar day (UTC+2)", () => {
    expect(eswatiniDayWindow("2026-12-23")).toEqual({
      from: "2026-12-22T22:00:00.000Z",
      to: "2026-12-23T22:00:00.000Z",
    })
  })

  it("accepts only real days", () => {
    expect(isCalendarDay("2026-12-23")).toBe(true)
    expect(isCalendarDay("2026-02-29")).toBe(false)
    expect(isCalendarDay("2026-12-23T00:00")).toBe(false)
    expect(isCalendarDay(null)).toBe(false)
  })
})

describe("railFor", () => {
  it("maps Ticketiv providers to the rails n8n accepts", () => {
    expect(railFor("momo")).toBe("momo")
    expect(railFor("paystack")).toBe("paystack")
    expect(railFor("deltapay")).toBe("other")
    expect(railFor(null)).toBe("other")
  })
})

describe("sumDailyTotals", () => {
  it("adds gross, count, rail fees and refunds per rail in emalangeni", () => {
    const totals = sumDailyTotals(
      "2026-12-23",
      [
        { provider: "momo", amountCents: 15_000, currency: "SZL", processorFeeCents: 300 },
        { provider: "momo", amountCents: 7_550, currency: "SZL", processorFeeCents: null },
        { provider: "paystack", amountCents: 20_000, currency: "SZL", processorFeeCents: 590 },
        { provider: "paystack", amountCents: 9_900, currency: "USD", processorFeeCents: 100 },
      ],
      [{ provider: "momo", amountCents: 5_000, currency: "SZL" }],
      42,
    )
    expect(totals).toEqual({
      date: "2026-12-23",
      currency: "SZL",
      rails: [
        { rail: "momo", gross: 225.5, count: 2, fees: 3, refunds: 50 },
        { rail: "paystack", gross: 200, count: 1, fees: 5.9, refunds: 0 },
      ],
      sms_sent: 42,
      other_currency_records: 1,
    })
  })

  it("counts rand one to one as emalangeni, in sales, fees and refunds", () => {
    const totals = sumDailyTotals(
      "2026-11-02",
      [
        { provider: "paystack", amountCents: 7_000, currency: "ZAR", processorFeeCents: 203 },
        { provider: "paystack", amountCents: 5_000, currency: "SZL", processorFeeCents: null },
      ],
      [
        { provider: "paystack", amountCents: 2_000, currency: "ZAR" },
        { provider: "paystack", amountCents: 1_000, currency: "USD" },
      ],
      0,
    )
    expect(totals.currency).toBe("SZL")
    expect(totals.rails).toEqual([{ rail: "paystack", gross: 120, count: 2, fees: 2.03, refunds: 20 }])
    expect(totals.other_currency_records).toBe(1)
  })

  it("reports a refund on a rail with no sales that day", () => {
    const totals = sumDailyTotals("2026-12-23", [], [{ provider: "paystack", amountCents: 1_000, currency: "SZL" }], 0)
    expect(totals.rails).toEqual([{ rail: "paystack", gross: 0, count: 0, fees: 0, refunds: 10 }])
  })

  it("returns no rails on a quiet day", () => {
    expect(sumDailyTotals("2026-12-23", [], [], 0).rails).toEqual([])
  })

  it("never returns fan fields", () => {
    const raw = JSON.stringify(sumDailyTotals("2026-12-23", [{ provider: "momo", amountCents: 100, currency: "SZL", processorFeeCents: 0 }], [], 1))
    expect(/"(fan|buyer|listener|reader|attendee|ticket_holder)(_[a-z_]+)?"\s*:/i.test(raw)).toBe(false)
  })
})
