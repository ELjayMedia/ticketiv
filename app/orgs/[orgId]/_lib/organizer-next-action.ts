import { eventTimeZone, zonedDayKey } from "@ticketiv/shared"

import { deriveEventLifecycle, EVENT_END_GRACE_MS } from "@/lib/events/lifecycle"

type EventOccurrence = {
  starts_at?: string | null
  ends_at?: string | null
}

export type JourneyEvent = EventOccurrence & {
  id: string
  title?: string | null
  status?: string | null
  updated_at?: string | null
  cancelled_at?: string | null
  tz?: string | null
  venues?: { tz?: string | null } | null
  event_dates?: EventOccurrence[] | null
}

function timestamp(value?: string | null) {
  return value ? Date.parse(value) : Number.NaN
}

function occurrenceWindow(row: EventOccurrence) {
  const start = timestamp(row.starts_at)
  const end = timestamp(row.ends_at)
  if (!Number.isFinite(start)) return []
  return [{ start, end: Number.isFinite(end) && end >= start ? end : start }]
}

export function getEventNextAction(orgId: string, event: JourneyEvent, now = Date.now()) {
  const root = `/orgs/${orgId}/events/${event.id}`
  const overview = { kind: "overview", label: "View event", href: root } as const
  const occurrences = (event.event_dates ?? []).flatMap(occurrenceWindow)
  const windows = occurrences.length > 0 ? occurrences : occurrenceWindow(event)
  const schedule = windows.reduce<{ start: number; end: number } | null>((range, window) =>
    range ? { start: Math.min(range.start, window.start), end: Math.max(range.end, window.end) } : window, null)
  const lifecycle = deriveEventLifecycle({
    status: event.cancelled_at ? "cancelled" : event.status,
    eventStartsAt: schedule ? new Date(schedule.start).toISOString() : event.starts_at,
    eventEndsAt: schedule ? new Date(schedule.end).toISOString() : event.ends_at,
    nowMs: now,
  })
  if (lifecycle === "cancelled") return overview
  if (lifecycle === "draft") return { kind: "draft", label: "Continue setup", href: `${root}/edit?step=basics` } as const
  if (event.status === "archived" || lifecycle === "ended") {
    return { kind: "results", label: "Review results", href: `${root}?tab=performance` } as const
  }

  if ((event.status === "published" || event.status === "paused") && schedule) {
    const zone = eventTimeZone(event.tz, event.venues?.tz)
    const today = zonedDayKey(now, zone)
    const isDoorWindow = windows.some(({ start, end }) =>
      zonedDayKey(start, zone) === today ||
      (start <= now && now <= end + (end === schedule.end ? EVENT_END_GRACE_MS : 0)),
    )
    if (isDoorWindow) return { kind: "door", label: "Open Door", href: `${root}/door` } as const
  }
  if (event.status === "published") return { kind: "sales", label: "Manage sales", href: `${root}/orders` } as const
  return overview
}

export function getWorkspaceNextAction(orgId: string, events: JourneyEvent[], now = Date.now()) {
  const priorities = { door: 0, draft: 1, sales: 2, results: 3, overview: 4 }
  const selected = events
    .map((event) => ({ event, action: getEventNextAction(orgId, event, now) }))
    .sort((a, b) => {
      const priority = priorities[a.action.kind] - priorities[b.action.kind]
      if (priority) return priority
      if (a.action.kind === "draft") {
        return (timestamp(b.event.updated_at) || 0) - (timestamp(a.event.updated_at) || 0)
      }
      const aStart = timestamp(a.event.starts_at)
      const bStart = timestamp(b.event.starts_at)
      if (!Number.isFinite(aStart)) return Number.isFinite(bStart) ? 1 : 0
      if (!Number.isFinite(bStart)) return -1
      return a.action.kind === "results" ? bStart - aStart : aStart - bStart
    })[0]
  if (selected) return { ...selected.action, eventTitle: selected.event.title ?? null }
  return { kind: "new", label: "Create your first event", href: `/orgs/${orgId}/events/new`, eventTitle: null } as const
}
