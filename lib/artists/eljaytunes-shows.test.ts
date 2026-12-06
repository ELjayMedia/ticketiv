import { describe, expect, it } from "vitest"
import { toEljayTunesShows, type PublicShowRow } from "@/lib/artists/eljaytunes-shows"

const now = Date.parse("2026-12-07T12:00:00Z")
const base = {
  id: "1", slug: "pilot-show", title: "Pilot show", visibility: "public", status: "published",
  starts_at: "2026-12-09T15:00:00Z", cancelled_at: null,
} satisfies PublicShowRow

describe("EljayTunes reverse show projection", () => {
  it("exposes only public upcoming shows, never drafts, unlisted, cancelled or past events", () => {
    expect(toEljayTunesShows([
      base,
      base,
      { ...base, slug: "private", visibility: "private" },
      { ...base, slug: "unlisted", visibility: "unlisted" },
      { ...base, slug: "draft", status: "draft" },
      { ...base, slug: "cancelled", cancelled_at: "2026-12-06T15:00:00Z" },
      { ...base, slug: "past", starts_at: "2026-12-06T15:00:00Z" },
      { ...base, slug: "../secret" },
    ], now)).toEqual([{
      title: "Pilot show",
      starts_at: "2026-12-09T15:00:00Z",
      ticket_url: "https://uat.ticketiv.app/events/pilot-show",
    }])
  })

  it("uses the next future occurrence when an event has several dates", () => {
    expect(toEljayTunesShows([{
      ...base, starts_at: "2026-12-08T10:00:00Z",
      event_dates: [
        { starts_at: "2026-12-12T10:00:00Z" },
        { starts_at: "2026-12-10T10:00:00Z" },
      ],
    }], now)[0]?.starts_at).toBe("2026-12-10T10:00:00Z")
  })
})
