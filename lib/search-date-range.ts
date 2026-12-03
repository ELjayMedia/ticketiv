import { DEFAULT_EVENT_TIME_ZONE, wallTimeToInstant, zonedParts } from "@ticketiv/shared"

/** Convert a native date-input value to an inclusive search bound in the event zone. */
export function searchDateBound(value: string, endOfDay = false): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null
  const [year, month, day] = value.split("-").map(Number)
  const date = wallTimeToInstant({
    year, month, day,
    hour: endOfDay ? 23 : 0,
    minute: endOfDay ? 59 : 0,
    second: endOfDay ? 59 : 0,
  }, DEFAULT_EVENT_TIME_ZONE)
  return new Date(date.getTime() + (endOfDay ? 999 : 0)).toISOString()
}

export function searchDateInputValue(bound: string | null | undefined): string {
  if (!bound) return ""
  const parsed = new Date(bound)
  if (!Number.isFinite(parsed.getTime())) return ""
  const { year, month, day } = zonedParts(parsed, DEFAULT_EVENT_TIME_ZONE)
  return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-")
}
