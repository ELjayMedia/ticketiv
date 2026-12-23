import { describe, expect, it } from "vitest"

import {
  maskPhone,
  parseSupportLookupInput,
  sameEmail,
  samePhone,
  signSupportLookup,
  summariseRefunds,
  verifySupportLookupSignature,
  withinLookback,
} from "../support-lookup-core"

const SECRET = "s".repeat(40)
const NOW = 1_800_000_000
const BODY = '{"email":"fan@example.com"}'

describe("support lookup signature (TICK-543)", () => {
  it("accepts a fresh, correctly signed body", () => {
    const sig = signSupportLookup(SECRET, String(NOW), BODY)
    expect(verifySupportLookupSignature(SECRET, String(NOW), sig, BODY, NOW + 10)).toBe(true)
  })

  it("rejects a stale timestamp", () => {
    const sig = signSupportLookup(SECRET, String(NOW), BODY)
    expect(verifySupportLookupSignature(SECRET, String(NOW), sig, BODY, NOW + 181)).toBe(false)
  })

  it("rejects a changed body, a wrong secret and a missing secret", () => {
    const sig = signSupportLookup(SECRET, String(NOW), BODY)
    expect(verifySupportLookupSignature(SECRET, String(NOW), sig, BODY + " ", NOW)).toBe(false)
    expect(verifySupportLookupSignature("t".repeat(40), String(NOW), sig, BODY, NOW)).toBe(false)
    expect(verifySupportLookupSignature(undefined, String(NOW), sig, BODY, NOW)).toBe(false)
    expect(verifySupportLookupSignature("short", String(NOW), signSupportLookup("short", String(NOW), BODY), BODY, NOW)).toBe(false)
  })

  it("rejects malformed headers", () => {
    expect(verifySupportLookupSignature(SECRET, "abc", "00", BODY, NOW)).toBe(false)
    expect(verifySupportLookupSignature(SECRET, String(NOW), "not-hex", BODY, NOW)).toBe(false)
    expect(verifySupportLookupSignature(SECRET, null, null, BODY, NOW)).toBe(false)
  })
})

describe("support lookup input", () => {
  it("normalises email and phone", () => {
    expect(parseSupportLookupInput({ email: " Fan@Example.com ", phone: "+268 7612 3456" })).toEqual({
      ok: true,
      input: { email: "fan@example.com", phoneDigits: "26876123456", reference: null },
    })
  })

  it("accepts a reference on its own", () => {
    expect(parseSupportLookupInput({ reference: "PAY-ABC123" })).toEqual({
      ok: true,
      input: { email: null, phoneDigits: null, reference: "PAY-ABC123" },
    })
  })

  it("rejects empty, unknown and malformed input", () => {
    expect(parseSupportLookupInput({})).toEqual({ ok: false, error: "nothing_to_look_up" })
    expect(parseSupportLookupInput({ email: "a@b.co", name: "x" })).toEqual({ ok: false, error: "unknown_field" })
    expect(parseSupportLookupInput({ email: "not-an-email" })).toEqual({ ok: false, error: "invalid_email" })
    expect(parseSupportLookupInput({ phone: "123" })).toEqual({ ok: false, error: "invalid_phone" })
    expect(parseSupportLookupInput({ reference: "a b;drop" })).toEqual({ ok: false, error: "invalid_reference" })
    expect(parseSupportLookupInput({ email: 5 })).toEqual({ ok: false, error: "invalid_field" })
    expect(parseSupportLookupInput([])).toEqual({ ok: false, error: "invalid_body" })
  })
})

describe("matching and output helpers", () => {
  it("matches phones with or without the country code", () => {
    expect(samePhone("+268 7612 3456", "76123456")).toBe(true)
    expect(samePhone("0027 82 000 1111", "26876123456")).toBe(false)
    expect(samePhone(null, "76123456")).toBe(false)
  })

  it("matches emails exactly, ignoring case", () => {
    expect(sameEmail("Fan@Example.com", "fan@example.com")).toBe(true)
    expect(sameEmail("myfan@example.com", "fan@example.com")).toBe(false)
  })

  it("masks phones to the last four digits", () => {
    expect(maskPhone("+268 7612 3456")).toBe("••••3456")
    expect(maskPhone("12")).toBeNull()
  })

  it("keeps the last 12 months only", () => {
    const now = new Date("2027-01-10T00:00:00Z")
    expect(withinLookback("2026-06-01T00:00:00Z", now)).toBe(true)
    expect(withinLookback("2025-12-01T00:00:00Z", now)).toBe(false)
    expect(withinLookback("garbage", now)).toBe(false)
  })

  it("folds refund rows into one status", () => {
    expect(summariseRefunds([])).toBe("none")
    expect(summariseRefunds(["cancelled"])).toBe("none")
    expect(summariseRefunds(["requested"])).toBe("requested")
    expect(summariseRefunds(["requested", "processing"])).toBe("in_progress")
    expect(summariseRefunds(["failed", "processed"])).toBe("refunded")
    expect(summariseRefunds(["failed"])).toBe("failed")
  })
})
