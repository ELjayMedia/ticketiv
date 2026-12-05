import { DEFAULT_EVENT_TIME_ZONE } from "@ticketiv/shared"

type JourneyEvent = {
  id: string
  title?: string | null
  status?: string | null
  starts_at?: string | null
  ends_at?: string | null
  updated_at?: string | null
}

const eventDay = new Intl.DateTimeFormat("en", {
  timeZone: DEFAULT_EVENT_TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
})

function timestamp(value?: string | null) {
  return value ? Date.parse(value) : Number.NaN
}

export function getEventNextAction(orgId: string, event: JourneyEvent, now = Date.now()) {
  const root = `/orgs/${orgId}/events/${event.id}`
  if (event.status === "draft") return { kind: "draft", label: "Continue setup", href: `${root}/edit?step=basics` } as const
  const start = timestamp(event.starts_at)
  const end = timestamp(event.ends_at)
  const ended = Number.isFinite(end) ? end < now : start < now && eventDay.format(start) !== eventDay.format(now)
  if (event.status === "archived" || ended) return { kind: "results", label: "Review results", href: `${root}?tab=performance` } as const
  const isToday = Number.isFinite(start) && eventDay.format(start) === eventDay.format(now)
  const isOngoing = start <= now && end >= now
  if ((event.status === "published" || event.status === "paused") && (isToday || isOngoing)) {
    return { kind: "door", label: "Open Door", href: `${root}/door` } as const
  }
  if (event.status === "published") return { kind: "sales", label: "Manage sales", href: `${root}/orders` } as const
  return { kind: "overview", label: "View event", href: root } as const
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
