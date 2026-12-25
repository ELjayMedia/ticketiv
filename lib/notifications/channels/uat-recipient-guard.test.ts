import { describe, expect, it } from "vitest"
import { uatEmailRecipientAllowed, uatPhoneRecipientAllowed } from "./uat-recipient-guard"

describe("UAT email recipient guard", () => {
  it("does not restrict production or unset environments", () => {
    expect(uatEmailRecipientAllowed("anyone@example.com", { DEPLOYMENT_ENV: "production" })).toBe(true)
    expect(uatEmailRecipientAllowed("anyone@example.com", {})).toBe(true)
  })

  it("sends nothing on UAT when no inbox is approved", () => {
    expect(uatEmailRecipientAllowed("buyer@example.com", { DEPLOYMENT_ENV: "uat" })).toBe(false)
    expect(uatEmailRecipientAllowed("buyer@example.com", { DEPLOYMENT_ENV: "uat", UAT_EMAIL_ALLOWLIST: " , " })).toBe(false)
  })

  it("allows only listed inboxes on UAT, case-insensitively", () => {
    const env = { DEPLOYMENT_ENV: "UAT", UAT_EMAIL_ALLOWLIST: "qa@example.test, Owner@Example.com" }
    expect(uatEmailRecipientAllowed("owner@example.com", env)).toBe(true)
    expect(uatEmailRecipientAllowed(" QA@example.test ", env)).toBe(true)
    expect(uatEmailRecipientAllowed("customer@example.com", env)).toBe(false)
    expect(uatEmailRecipientAllowed("", env)).toBe(false)
  })

  it("treats the free-claim pilot recipient as approved", () => {
    const env = { DEPLOYMENT_ENV: "uat", TICKETIV_UAT_FREE_CLAIM_RECIPIENT: "pilot@example.test" }
    expect(uatEmailRecipientAllowed("pilot@example.test", env)).toBe(true)
    expect(uatEmailRecipientAllowed("other@example.test", env)).toBe(false)
  })

  it("does not treat a partial match as approved", () => {
    const env = { DEPLOYMENT_ENV: "uat", UAT_EMAIL_ALLOWLIST: "qa@example.test" }
    expect(uatEmailRecipientAllowed("xqa@example.test", env)).toBe(false)
    expect(uatEmailRecipientAllowed("qa@example.test.evil.com", env)).toBe(false)
  })
})

describe("UAT phone recipient guard", () => {
  it("does not restrict other environments", () => {
    expect(uatPhoneRecipientAllowed("+26876123456", { DEPLOYMENT_ENV: "production" })).toBe(true)
  })
  it("messages nothing on UAT when no number is approved", () => {
    expect(uatPhoneRecipientAllowed("+26876123456", { DEPLOYMENT_ENV: "uat" })).toBe(false)
  })
  it("matches approved numbers whatever the formatting", () => {
    const env = { DEPLOYMENT_ENV: "uat", UAT_PHONE_ALLOWLIST: "+268 7612 3456", TICKETIV_UAT_FREE_CLAIM_RECIPIENT_PHONE: "0027821234567" }
    expect(uatPhoneRecipientAllowed("26876123456", env)).toBe(true)
    expect(uatPhoneRecipientAllowed("+27 82 123 4567", env)).toBe(true)
    expect(uatPhoneRecipientAllowed("+26876000000", env)).toBe(false)
  })
})
