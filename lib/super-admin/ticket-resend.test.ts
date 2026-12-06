import { describe, expect, it } from "vitest"
import { ticketResendBlocker } from "./ticket-resend"

describe("ticket resend availability", () => {
  it.each(["pending", "failed"])("does not offer resend for a %s order", (status) => {
    expect(ticketResendBlocker(status, [{ status: "pending" }])).toMatch(/Payment hasn’t completed/)
  })
  it.each(["issued", "checked_in", "transferred"])("offers resend on paid orders with a %s ticket", (status) => {
    expect(ticketResendBlocker("paid", [{ status }])).toBeNull()
  })
  it("does not offer resend without a deliverable ticket", () => {
    expect(ticketResendBlocker("paid", [])).toMatch(/no tickets available/)
    expect(ticketResendBlocker("paid", [{ status: "revoked" }])).toMatch(/no tickets available/)
    expect(ticketResendBlocker("refunded", [{ status: "refunded" }])).toMatch(/no tickets available/)
  })
})
