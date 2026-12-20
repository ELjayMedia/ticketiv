import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"

vi.mock("server-only", () => ({}))

import { contactKey, issueOptOutToken, maskContact, verifyOptOutToken } from "@/lib/notifications/contact-opt-out"
import { renderGuestFollowup } from "@/lib/notifications/guest-followup"

describe("opt-out links", () => {
  const original = process.env.TICKET_TOKEN_SECRET
  beforeEach(() => { process.env.TICKET_TOKEN_SECRET = "test-secret" })
  afterEach(() => { process.env.TICKET_TOKEN_SECRET = original })

  it("builds the same contact key as fn_contact_key", () => {
    expect(contactKey(" Ada@Example.com ", "+268 7612 3456")).toBe("e:ada@example.com")
    expect(contactKey(null, "+268 7612 3456")).toBe("p:26876123456")
    expect(contactKey(null, null)).toBeNull()
  })
  it("round-trips and refuses tampering", () => {
    const token = issueOptOutToken("p:26876123456")!
    expect(verifyOptOutToken(token)).toBe("p:26876123456")
    const forged = `${Buffer.from("p:26800000000").toString("base64url")}.${token.split(".")[1]}`
    expect(verifyOptOutToken(forged)).toBeNull()
    expect(verifyOptOutToken("nonsense")).toBeNull()
  })
  it("needs the signing secret", () => {
    delete process.env.TICKET_TOKEN_SECRET
    expect(issueOptOutToken("e:a@b.co")).toBeNull()
  })
  it("masks the contact on the stop page", () => {
    expect(maskContact("e:ada@example.com")).toBe("a••@example.com")
    expect(maskContact("p:26876123456")).toBe("•••• 3456")
  })
})

describe("guest follow-up message", () => {
  const message = renderGuestFollowup({
    eventTitle: "Bushfire <2026>",
    signupUrl: "https://ticketiv.app/signup?next=/tickets",
    stopUrl: "https://ticketiv.app/stop/abc",
  })
  it("links to sign-up and to stopping, in every channel", () => {
    for (const body of [message.text, message.html, message.sms]) {
      expect(body).toContain("/signup?next=/tickets")
      expect(body).toContain("/stop/abc")
    }
  })
  it("escapes the event name in HTML", () => {
    expect(message.html).toContain("Bushfire &lt;2026&gt;")
  })
})
