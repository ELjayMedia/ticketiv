import { eventTimeZone, formatEventDate, formatTimeRange } from "@/lib/format"

export function formatBuyerSchedule(
  rows: ReadonlyArray<{ starts_at: string; ends_at: string | null }>,
  eventZone?: string | null,
  venueZone?: string | null,
) {
  const zone = eventTimeZone(eventZone, venueZone)
  const unique = new Map<string, { start: Date; end: Date | null }>()
  for (const row of rows) {
    const start = new Date(row.starts_at)
    if (!Number.isFinite(start.getTime())) continue
    const rawEnd = row.ends_at ? new Date(row.ends_at) : null
    const end = rawEnd && rawEnd > start ? rawEnd : null
    const key = `${start.toISOString()}/${end?.toISOString() ?? ""}`
    unique.set(key, { start, end })
  }
  if (unique.size < 2) return []
  return [...unique.entries()]
    .sort(([, a], [, b]) => a.start.getTime() - b.start.getTime())
    .map(([key, { start, end }]) => ({
      key,
      startsAt: start.toISOString(),
      dateLabel: formatEventDate(start, end, zone),
      timeLabel: formatTimeRange(start, end, zone),
    }))
}

export type BuyerScheduleRow = ReturnType<typeof formatBuyerSchedule>[number]
