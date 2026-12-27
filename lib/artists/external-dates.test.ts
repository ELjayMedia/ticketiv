import { describe, expect, it } from "vitest"

import { checkExternalTicketUrl, externalDateErrorMessage, splitExternalDates, toExternalTourDate, zonedLocalToIso } from "@/lib/artists/external-dates"

const now = Date.parse("2027-01-10T10:00:00Z")
const row = {
  id: "0b6b2d4e-7c1f-4c8a-9a51-2f0f0d1c6a11",
  title: "Gospel Night Live",
  starts_at: "2027-03-12T17:30:00Z",
  tz: "Africa/Johannesburg",
  venue_name: "Joburg Theatre",
  city: "Johannesburg",
  country: "South Africa",
  ticket_url: "https://www.quicket.co.za/events/12345-gospel-night/",
}

describe("TICK-563 outside ticket links", () => {
  it("accepts an https link on another site and keeps its host for the button", () => {
    expect(checkExternalTicketUrl("https://www.quicket.co.za/events/12345/")).toEqual({
      ok: true, url: "https://www.quicket.co.za/events/12345/", host: "quicket.co.za",
    })
    expect(checkExternalTicketUrl("  https://webtickets.co.za/v2/event.aspx?itemid=1  ").ok).toBe(true)
  })

  it("refuses http, other schemes, credentials, bare hosts and spaces", () => {
    expect(checkExternalTicketUrl("http://quicket.co.za/e/1")).toEqual({ ok: false, reason: "not_https" })
    expect(checkExternalTicketUrl("javascript:alert(1)")).toEqual({ ok: false, reason: "not_https" })
    expect(checkExternalTicketUrl("https://user:pass@quicket.co.za/")).toEqual({ ok: false, reason: "invalid" })
    expect(checkExternalTicketUrl("https://localhost/x")).toEqual({ ok: false, reason: "invalid" })
    expect(checkExternalTicketUrl("https://quicket.co.za/a b")).toEqual({ ok: false, reason: "invalid" })
    expect(checkExternalTicketUrl("quicket.co.za")).toEqual({ ok: false, reason: "invalid" })
    expect(checkExternalTicketUrl(42)).toEqual({ ok: false, reason: "invalid" })
  })

  it("refuses Ticketiv's own hosts, because a show sold on Ticketiv is a real event", () => {
    for (const url of ["https://ticketiv.app/events/x", "https://uat.ticketiv.app/events/x", "https://www.ticketiv.com/", "https://TICKETIV.APP"]) {
      expect(checkExternalTicketUrl(url)).toEqual({ ok: false, reason: "ticketiv" })
    }
    // A look-alike host is somebody else's site, not Ticketiv.
    expect(checkExternalTicketUrl("https://ticketiv.app.evil.example/x").ok).toBe(true)
  })
})

describe("TICK-563 listed dates on the tour", () => {
  it("becomes an upcoming tour date tagged as elsewhere, in the show's own time zone", () => {
    expect(toExternalTourDate(row, now)).toEqual({
      id: `external-${row.id}`,
      title: "Gospel Night Live",
      slug: "",
      starts_at: "2027-03-12T17:30:00.000Z",
      venue_name: "Joburg Theatre",
      city: "Johannesburg",
      tz: "Africa/Johannesburg",
      display_order: 3,
      lifecycle: "upcoming",
      external: { url: row.ticket_url, host: "quicket.co.za" },
    })
  })

  it("names an untitled date after its venue and city", () => {
    expect(toExternalTourDate({ ...row, title: null }, now)?.title).toBe("Joburg Theatre, Johannesburg")
  })

  it("drops past dates, broken links and unknown zones fall back to Eswatini", () => {
    expect(toExternalTourDate({ ...row, starts_at: "2027-01-09T10:00:00Z" }, now)).toBeNull()
    expect(toExternalTourDate({ ...row, ticket_url: "http://quicket.co.za/x" }, now)).toBeNull()
    expect(toExternalTourDate({ ...row, starts_at: "not a date" }, now)).toBeNull()
    expect(toExternalTourDate({ ...row, tz: "Mars/Olympus" }, now)?.tz).toBe("Africa/Mbabane")
  })

  it("keeps a show that started a few hours ago as on now", () => {
    expect(toExternalTourDate({ ...row, starts_at: "2027-01-10T08:00:00Z" }, now)?.lifecycle).toBe("live")
  })
})

describe("TICK-563 local time entry", () => {
  it("reads the typed time in the show's zone", () => {
    expect(zonedLocalToIso("2027-03-12", "19:30", "Africa/Johannesburg")).toBe("2027-03-12T17:30:00.000Z")
    expect(zonedLocalToIso("2027-03-12", "19:30", "Africa/Mbabane")).toBe("2027-03-12T17:30:00.000Z")
    expect(zonedLocalToIso("2027-07-01", "20:00", "Europe/London")).toBe("2027-07-01T19:00:00.000Z")
    expect(zonedLocalToIso("2027-01-15", "20:00", "Europe/London")).toBe("2027-01-15T20:00:00.000Z")
  })

  it("refuses malformed input", () => {
    expect(zonedLocalToIso("12/03/2027", "19:30", "Africa/Mbabane")).toBeNull()
    expect(zonedLocalToIso("2027-13-01", "19:30", "Africa/Mbabane")).toBeNull()
    expect(zonedLocalToIso("2027-03-12", "25:00", "Africa/Mbabane")).toBeNull()
  })
})

describe("TICK-563 error copy", () => {
  it("explains database refusals in plain words", () => {
    expect(externalDateErrorMessage({ message: "ticket_link_ticketiv" })).toMatch(/lineup/)
    expect(externalDateErrorMessage({ code: "42501" })).toBe("Your role can't do this.")
    expect(externalDateErrorMessage({ code: "23514" })).toMatch(/https/)
  })
})

describe("TICK-563 workspace list", () => {
  it("splits upcoming and past with the same 12-hour grace as the public page", () => {
    const rows = [
      { id: "a", starts_at: "2027-01-09T10:00:00Z" },
      { id: "b", starts_at: "2027-02-01T10:00:00Z" },
      { id: "c", starts_at: "2027-01-10T01:00:00Z" },
      { id: "d", starts_at: "2027-01-05T10:00:00Z" },
    ]
    const { upcoming, past } = splitExternalDates(rows, now)
    expect(upcoming.map((r) => r.id)).toEqual(["c", "b"])
    expect(past.map((r) => r.id)).toEqual(["a", "d"])
  })
})
