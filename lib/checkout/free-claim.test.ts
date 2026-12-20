import { describe, expect, it } from "vitest"
import { freeClaimPilotContacts, isComplimentaryCart, isFreeClaimPilotEvent, isFreeClaimPilotPhone, isFreeClaimPilotRecipient, isFreeClaimRequestId, normalizeFreeClaimEmail } from "./free-claim"

describe("free guest checkout eligibility", () => {
  it("uses one explicitly configured UAT event only", () => {
    const id = "dd048191-baaf-0000-0000-000000000000"
    const config = { DEPLOYMENT_ENV: "uat", TICKETIV_UAT_FREE_CLAIM_EVENT_ID: id, TICKETIV_UAT_FREE_CLAIM_RECIPIENT: "buyer@example.test" }
    expect(isFreeClaimPilotEvent(id, config)).toBe(true)
    expect(isFreeClaimPilotEvent(id, { ...config, DEPLOYMENT_ENV: "production" })).toBe(false)
    expect(isFreeClaimPilotEvent(id, { DEPLOYMENT_ENV: "uat" })).toBe(false)
    expect(isFreeClaimPilotEvent("another", config)).toBe(false)
    expect(isFreeClaimPilotRecipient("buyer@example.test", config)).toBe(true)
    expect(isFreeClaimPilotRecipient("other@example.test", config)).toBe(false)
    expect(isFreeClaimRequestId(id)).toBe(true)
    expect(isFreeClaimRequestId("bad")).toBe(false)
  })
  it("only accepts an all-zero nonempty cart", () => {
    expect(isComplimentaryCart([])).toBe(false)
    expect(isComplimentaryCart([{ priceMinor: 0 }])).toBe(true)
    expect(isComplimentaryCart([{ priceMinor: 0 }, { priceMinor: 1 }])).toBe(false)
  })
  it("requires valid contact before issuing even a free ticket", () => {
    for (const bad of ["", "  ", "no-at-sign", "a@b", "a b@c.com", "a".repeat(255) + "@b.com", null]) {
      expect(normalizeFreeClaimEmail(bad)).toBeNull()
    }
    expect(normalizeFreeClaimEmail(" buyer+uat@example.test ")).toBe("buyer+uat@example.test")
  })
})

describe("free claim pilot with a phone", () => {
  const id = "dd048191-baaf-0000-0000-000000000000"
  const phoneOnly = { DEPLOYMENT_ENV: "uat", TICKETIV_UAT_FREE_CLAIM_EVENT_ID: id, TICKETIV_UAT_FREE_CLAIM_RECIPIENT_PHONE: "+268 7612 3456" }
  it("runs with only an approved test phone", () => {
    expect(isFreeClaimPilotEvent(id, phoneOnly)).toBe(true)
    expect(isFreeClaimPilotPhone("7612 3456", phoneOnly)).toBe(true)
    expect(isFreeClaimPilotPhone("7612 3457", phoneOnly)).toBe(false)
    expect(isFreeClaimPilotPhone("7612 3456", { ...phoneOnly, DEPLOYMENT_ENV: "production" })).toBe(false)
  })
  it("needs every given contact approved", () => {
    const both = { ...phoneOnly, TICKETIV_UAT_FREE_CLAIM_RECIPIENT: "pilot@example.test" }
    expect(freeClaimPilotContacts(null, "76123456", both)).toEqual({ email: null, phone: "76123456" })
    expect(freeClaimPilotContacts("pilot@example.test", "76123456", both)).not.toBeNull()
    expect(freeClaimPilotContacts("other@example.test", "76123456", both)).toBeNull()
    expect(freeClaimPilotContacts(null, "76000000", both)).toBeNull()
    expect(freeClaimPilotContacts(null, null, both)).toBeNull()
  })
})
