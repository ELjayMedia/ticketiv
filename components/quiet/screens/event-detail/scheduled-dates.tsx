import type { BuyerScheduleRow } from "@/lib/events/buyer-schedule"

export function ScheduledDates({ rows }: { rows: BuyerScheduleRow[] }) {
  return (
    <ul aria-label="Scheduled dates" className="mt-1 space-y-2">
      {rows.map((row) => (
        <li key={row.key}>
          <time dateTime={row.startsAt} className="block text-[15px] font-semibold">{row.dateLabel}</time>
          <span className="mt-0.5 block font-mono text-[11px] text-ink-3">{row.timeLabel}</span>
        </li>
      ))}
    </ul>
  )
}
