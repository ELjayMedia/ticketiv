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
