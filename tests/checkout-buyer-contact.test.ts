import { describe, expect, it } from "vitest"

import { checkBuyerContact, normalizeBuyerPhone } from "@/lib/checkout/contact"
import { checkoutPayBlocker } from "@/lib/checkout/pay-blocker"
import { paymentProvider } from "@/lib/payments/providers/catalog"

describe("normalizeBuyerPhone", () => {
  it.each([
    ["7612 3456", "+26876123456"],
    ["76-12-34-56", "+26876123456"],
    ["268 7612 3456", "+26876123456"],
    ["+268 7612 3456", "+26876123456"],
    ["00268 7612 3456", "+26876123456"],
    ["+27 82 123 4567", "+27821234567"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeBuyerPhone(input)).toBe(expected)
  })
  it.each(["", "123", "761234567", "+268 761 234", "+0 123 456 789", "phone"])("rejects %j", (input) => {
    expect(normalizeBuyerPhone(input)).toBeNull()
  })
})

describe("checkBuyerContact", () => {
  it("accepts a phone instead of an email", () => {
    expect(checkBuyerContact({ email: "", phone: "7612 3456" })).toEqual({ ok: true, email: null, phone: "+26876123456" })
  })
  it("accepts both", () => {
    expect(checkBuyerContact({ email: " a@b.co ", phone: "76123456" })).toEqual({ ok: true, email: "a@b.co", phone: "+26876123456" })
  })
  it("needs one of them", () => {
    expect(checkBuyerContact({ email: "", phone: " " })).toMatchObject({ ok: false, reason: "missing" })
  })
  it("rejects a bad email or phone even when the other is fine", () => {
    expect(checkBuyerContact({ email: "a@b", phone: "76123456" })).toMatchObject({ reason: "email_invalid" })
    expect(checkBuyerContact({ email: "a@b.co", phone: "123" })).toMatchObject({ reason: "phone_invalid" })
  })
  it("card payments need an email", () => {
    expect(checkBuyerContact({ email: "", phone: "76123456", emailRequired: true })).toMatchObject({ reason: "email_required" })
  })
  it("without WhatsApp/SMS delivery, the email is required and a bad saved phone is ignored", () => {
    expect(checkBuyerContact({ email: "", phone: "76123456", phoneDelivery: false })).toMatchObject({ reason: "email_required_for_phone" })
    expect(checkBuyerContact({ email: "a@b.co", phone: "123", phoneDelivery: false })).toEqual({ ok: true, email: "a@b.co", phone: null })
  })
})

describe("checkoutPayBlocker with a phone", () => {
  const base = { buyerEmail: "", buyerPhone: "76123456", holdRemaining: 300, lineCount: 1 }
  it("lets a phone-only buyer pay with MoMo", () => {
    expect(checkoutPayBlocker(base)).toBeNull()
  })
  it("asks for an email for card", () => {
    expect(checkoutPayBlocker({ ...base, emailRequired: true })).toBe("Card payments need an email")
  })
  it("names a bad phone", () => {
    expect(checkoutPayBlocker({ ...base, buyerPhone: "12" })).toBe("Check your phone number")
  })
})

describe("payment providers that need an email", () => {
  it("only Paystack requires one", () => {
    expect(paymentProvider("paystack").requiresBuyerEmail).toBe(true)
    expect(paymentProvider("momo").requiresBuyerEmail).toBe(false)
    expect(paymentProvider("deltapay").requiresBuyerEmail).toBe(false)
  })
})
