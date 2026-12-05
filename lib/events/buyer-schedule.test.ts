import { describe, expect, it } from "vitest"
import { formatBuyerSchedule } from "./buyer-schedule"

const first = { starts_at: "2027-01-02T00:30:00Z", ends_at: "2027-01-02T01:30:00Z" }
const second = { starts_at: "2027-01-04T00:30:00Z", ends_at: "2027-01-04T01:30:00Z" }

describe("buyer event schedule", () => {
  it("sorts distinct occurrences and formats them in the event time zone", () => {
    const schedule = formatBuyerSchedule([second, first, first], "America/New_York", "Africa/Mbabane")
    expect(schedule.map((row) => row.startsAt)).toEqual([
      "2027-01-02T00:30:00.000Z", "2027-01-04T00:30:00.000Z",
    ])
    expect(schedule[0]).toMatchObject({ dateLabel: "Fri 1 Jan", timeLabel: "19:30 → 20:30" })
  })

  it("falls back to the venue time zone and omits invalid ends", () => {
    const schedule = formatBuyerSchedule([first, { ...second, ends_at: "invalid" }], "Invalid/Zone", "Africa/Mbabane")
    expect(schedule[0]).toMatchObject({ dateLabel: "Sat 2 Jan", timeLabel: "02:30 → 03:30" })
    expect(schedule[1].timeLabel).toBe("02:30")
  })

  it("keeps the compact summary for empty, single and duplicate-only schedules", () => {
    for (const rows of [[], [first], [first, first], [first, { starts_at: "bad", ends_at: null }]]) {
      expect(formatBuyerSchedule(rows)).toEqual([])
    }
  })
})
