import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { renderEmail, renderWhatsApp, type TicketIssuedPayload } from "@/lib/notifications/templates"

const base: TicketIssuedPayload = {
  eventName: "Sundown <Sessions>",
  eventDate: "14 Mar 2027, 18:00",
  venueName: "Eplazini",
  ticketType: "General admission",
  ticketCount: 2,
  totalLabel: "SZL 900.00",
  ticketUrl: "https://ticketiv.app/o/abc.def",
  receiptUrl: "https://ticketiv.app/orders/1/confirmation",
  claimUrl: "https://ticketiv.app/tickets",
}

describe("ticket email (Option A stub)", () => {
  it("links to the secure ticket page and never embeds a QR image", () => {
    const { html, text, subject } = renderEmail(base)
    expect(subject).toBe("Your Sundown <Sessions> tickets")
    expect(html).toContain(`href="${base.ticketUrl}"`)
    expect(html).not.toMatch(/<img/i)
    expect(html).toContain("QR in your tickets")
    expect(text).toContain(`Open your tickets: ${base.ticketUrl}`)
  })

  it("escapes event, venue and ticket names", () => {
    const { html } = renderEmail(base)
    expect(html).toContain("Sundown &lt;Sessions&gt;")
    expect(html).not.toContain("<Sessions>")
  })

  it("uses singular copy and omits a missing venue", () => {
    const { html, text } = renderEmail({ ...base, ticketCount: 1, venueName: undefined })
    expect(html).toContain("Here is your ticket")
    expect(html).toContain("Open your ticket<")
    expect(text).not.toContain("Where:")
  })
})

describe("ticket WhatsApp message (Option A stub)", () => {
  it("leads with the event name and carries the secure link", () => {
    const body = renderWhatsApp(base)
    const lines = body.split("\n")
    expect(lines[0]).toBe("*SUNDOWN <SESSIONS>*")
    expect(lines[1]).toBe("Your 2 tickets are ready.")
    expect(body).toContain("Venue: Eplazini")
    expect(body).toContain(`Open your tickets: ${base.ticketUrl}`)
  })

  it("drops missing date and venue lines without leaving gaps", () => {
    const body = renderWhatsApp({ ...base, eventDate: "", venueName: undefined, claimUrl: undefined, ticketCount: 1 })
    expect(body).not.toMatch(/\n\n\n/)
    expect(body).not.toContain("Date:")
    expect(body).toContain("Your ticket is ready.")
  })
})
