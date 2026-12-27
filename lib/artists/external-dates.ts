import { eventTimeZone } from "@ticketiv/shared"

import type { ArtistTourDate } from "@/lib/events/artist-tour-dates"

/**
 * TICK-563 — tour dates an artist lists themselves, sold on another site.
 *
 * These are not Ticketiv events: no checkout, fee, payout or ledger entry is
 * ever created for them, and the ticket link always opens outside Ticketiv.
 * The database check constraint and fn_save_artist_external_date enforce the
 * same link rules as checkExternalTicketUrl below.
 */

export interface ArtistExternalDateRow {
  id: string
  artist_id?: string
  title: string | null
  starts_at: string
  tz: string | null
  venue_name: string
  city: string
  country: string | null
  ticket_url: string
}

/** Time zones offered in the form, by country (the show's local time is typed in this zone). */
export const EXTERNAL_DATE_TIME_ZONES: Array<[string, string]> = [
  ["Africa/Mbabane", "Eswatini"],
  ["Africa/Johannesburg", "South Africa"],
  ["Africa/Maseru", "Lesotho"],
  ["Africa/Gaborone", "Botswana"],
  ["Africa/Maputo", "Mozambique"],
  ["Africa/Windhoek", "Namibia"],
  ["Africa/Harare", "Zimbabwe"],
  ["Africa/Lusaka", "Zambia"],
  ["Africa/Blantyre", "Malawi"],
  ["Europe/London", "United Kingdom"],
]

const TICKETIV_HOST = /(^|\.)ticketiv\.(app|com|test)$/i
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i

export type ExternalTicketUrlCheck = { ok: true; url: string; host: string } | { ok: false; reason: "invalid" | "not_https" | "ticketiv" }

/** An outside ticket link: a full https address on a real host that isn't Ticketiv. */
export function checkExternalTicketUrl(value: unknown): ExternalTicketUrlCheck {
  if (typeof value !== "string") return { ok: false, reason: "invalid" }
  const raw = value.trim()
  if (!raw || raw.length > 500 || /\s/.test(raw)) return { ok: false, reason: "invalid" }
  if (!/^https:\/\//i.test(raw)) return { ok: false, reason: /^[a-z][a-z0-9+.-]*:/i.test(raw) ? "not_https" : "invalid" }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: "invalid" }
  }
  if (url.protocol !== "https:" || url.username || url.password || !HOST.test(url.hostname)) return { ok: false, reason: "invalid" }
  if (TICKETIV_HOST.test(url.hostname)) return { ok: false, reason: "ticketiv" }
  return { ok: true, url: raw, host: url.hostname.replace(/^www\./i, "").toLowerCase() }
}

/** A listed date as a tour-date row. Bad rows (link no longer valid, bad date) are dropped. */
export function toExternalTourDate(row: ArtistExternalDateRow, nowMs: number = Date.now()): ArtistTourDate | null {
  const link = checkExternalTicketUrl(row.ticket_url)
  const startsMs = Date.parse(row.starts_at)
  if (!link.ok || !Number.isFinite(startsMs)) return null
  // A show still counts as on for 12 hours after it starts, then drops off.
  if (startsMs < nowMs - 12 * 3600 * 1000) return null
  return {
    id: `external-${row.id}`,
    title: row.title?.trim() || [row.venue_name, row.city].filter(Boolean).join(", "),
    slug: "",
    starts_at: new Date(startsMs).toISOString(),
    venue_name: row.venue_name,
    city: row.city,
    tz: eventTimeZone(row.tz),
    display_order: 3,
    lifecycle: startsMs <= nowMs ? "live" : "upcoming",
    external: { url: link.url, host: link.host },
  }
}

/** Workspace list: upcoming (soonest first) and past (most recent first), with the same 12-hour grace as the public page. */
export function splitExternalDates<T extends { starts_at: string }>(rows: T[], nowMs: number = Date.now()) {
  const cutoff = nowMs - 12 * 3600 * 1000
  const upcoming = rows.filter((r) => Date.parse(r.starts_at) >= cutoff).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
  const past = rows.filter((r) => !(Date.parse(r.starts_at) >= cutoff)).sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at))
  return { upcoming, past }
}

/** "2027-03-12" + "19:30" in a zone → ISO instant, or null. Handles any IANA zone, not only UTC+2. */
export function zonedLocalToIso(date: string, time: string, timeZone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null
  const zone = eventTimeZone(timeZone)
  const [y, mo, d] = date.split("-").map(Number)
  const [h, mi] = time.split(":").map(Number)
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  // Offset of the zone at that wall time, found by formatting the guess back.
  const offsetAt = (instant: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(instant))
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
    return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - instant
  }
  let instant = wall - offsetAt(wall)
  instant = wall - offsetAt(instant)
  const check = new Date(instant)
  return Number.isFinite(check.getTime()) ? check.toISOString() : null
}

const ERRORS: Record<string, string> = {
  ticket_link_invalid: "The ticket link must be a full https:// address.",
  ticket_link_ticketiv: "That link is on Ticketiv. For a show sold on Ticketiv, ask the organiser to add you to the event's lineup instead.",
  date_in_past: "Pick a date that hasn't happened yet.",
  date_invalid: "Enter the date and start time.",
  place_required: "Add the venue and the city.",
  date_not_found: "That date no longer exists.",
  too_many_dates: "You already have 100 upcoming dates listed. Remove some first.",
  forbidden: "Your role can't do this.",
}

export function externalDateErrorMessage(error: { message?: string | null; code?: string | null } | null | undefined): string {
  const message = error?.message ?? ""
  const key = Object.keys(ERRORS).find((k) => message.includes(k))
  if (key) return ERRORS[key]
  if (error?.code === "42501") return ERRORS.forbidden
  if (error?.code === "23514") return "One of the fields isn't valid. The ticket link must be an https:// address that isn't on Ticketiv."
  return "Something went wrong. Please try again."
}
