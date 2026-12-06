import { describe, expect, it } from "vitest"
import { isComplimentaryCart, isFreeClaimPilotEvent, isFreeClaimPilotRecipient, isFreeClaimRequestId, normalizeFreeClaimEmail } from "./free-claim"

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
