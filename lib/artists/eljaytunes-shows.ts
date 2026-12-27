import { toExternalTourDate, type ArtistExternalDateRow } from "@/lib/artists/external-dates"
import { toArtistTourDate, type ArtistEventRow } from "@/lib/events/artist-tour-dates"

export type PublicShowRow = ArtistEventRow & { visibility: string | null }

export function toEljayTunesShows(events: PublicShowRow[], now = Date.now()) {
  const seen = new Set<string>()
  return events.filter((event) =>
    event.visibility === "public" && event.status === "published" && !event.cancelled_at
      && /^[a-z0-9][a-z0-9-]{0,199}$/i.test(event.slug)
  )
    .map((event) => toArtistTourDate(event, 0, now))
    .filter((event) => event.lifecycle === "upcoming" && Date.parse(event.starts_at) >= now)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.slug.localeCompare(b.slug))
    .filter(({ slug }) => {
      if (seen.has(slug)) return false
      seen.add(slug)
      return true
    })
    .slice(0, 10)
    .map(({ title, starts_at, slug }) => ({
      title,
      starts_at,
      ticket_url: `https://uat.ticketiv.app/events/${slug}`,
    }))
}

/**
 * TICK-563: tour dates the artist listed themselves, sold on another site.
 * Sent beside the Ticketiv shows with kind "elsewhere" and the outside link,
 * so EljayTunes can tag them "Tickets elsewhere" (TUNES-54). EljayTunes'
 * current pilot only accepts Ticketiv event links and drops these rows.
 */
export function toEljayTunesElsewhereShows(rows: ArtistExternalDateRow[], now = Date.now()) {
  return rows
    .map((row) => toExternalTourDate(row, now))
    .filter((date): date is NonNullable<typeof date> => date !== null && date.lifecycle === "upcoming" && Boolean(date.external))
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
    .slice(0, 10)
    .map((date) => ({
      kind: "elsewhere" as const,
      title: date.title,
      starts_at: date.starts_at,
      city: date.city ?? null,
      venue_name: date.venue_name ?? null,
      ticket_url: date.external!.url,
    }))
}
