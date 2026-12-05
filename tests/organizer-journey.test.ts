import { describe, expect, it } from "vitest"

import { getReadinessAction } from "../components/event-wizard/readiness-action"

import { getEventNextAction, getWorkspaceNextAction } from "../app/orgs/[orgId]/_lib/organizer-next-action"
import { EVENT_SETUP_STAGES, getEventSetupStep } from "../app/orgs/[orgId]/events/[eventId]/edit/event-setup-steps"

describe("organizer event setup navigation", () => {
  it("presents three setup stages and preserves each legacy step URL", () => {
    expect(EVENT_SETUP_STAGES.map(({ label }) => label)).toEqual(["Details", "Tickets", "Review & publish"])
    for (const key of ["basics", "schedule", "venue", "lineup", "sponsors"]) {
      expect(getEventSetupStep(key)).toMatchObject({ key, stage: "details" })
    }
    for (const key of ["tickets", "policies"]) {
      expect(getEventSetupStep(key)).toMatchObject({ key, stage: "tickets" })
    }
    expect(getEventSetupStep("publish")).toMatchObject({ key: "publish", stage: "review" })
    expect(getEventSetupStep("unknown").key).toBe("basics")
    expect(getEventSetupStep(null).key).toBe("basics")
    for (const stage of EVENT_SETUP_STAGES) {
      expect(getEventSetupStep(stage.entry).stage).toBe(stage.key)
    }
  })
})

describe("organizer next action", () => {
  const now = Date.parse("2026-12-05T08:00:00Z")
  const draft = { id: "draft", status: "draft", title: "New event" }
  const sale = { id: "sale", status: "published", starts_at: "2026-12-06T19:00:00Z" }
  const today = { id: "today", status: "published", starts_at: "2026-12-05T19:00:00Z" }
  const past = { id: "past", status: "published", starts_at: "2026-12-04T19:00:00Z", ends_at: "2026-12-05T01:00:00Z" }
  const ongoing = { ...past, ends_at: "2026-12-06T01:00:00Z" }

  it("links directly to setup, sales, event-day tools and results", () => {
    expect(getEventNextAction("org", draft, now).href).toBe("/orgs/org/events/draft/edit?step=basics")
    expect(getEventNextAction("org", sale, now).href).toBe("/orgs/org/events/sale/orders")
    expect(getEventNextAction("org", today, now).href).toBe("/orgs/org/events/today/door")
    expect(getEventNextAction("org", past, now).href).toBe("/orgs/org/events/past?tab=performance")
    expect(getEventNextAction("org", ongoing, now).kind).toBe("door")
    expect(getEventNextAction("org", { ...sale, status: "paused" }, now).kind).toBe("overview")
  })

  it("keeps Door on the later occurrence and through final grace, then shows results", () => {
    const multi = {
      ...today,
      starts_at: "2026-12-02T19:00:00Z",
      ends_at: "2026-12-02T22:00:00Z",
      event_dates: [
        { starts_at: "2026-12-05T22:00:00Z", ends_at: "2026-12-06T01:00:00Z" },
        { starts_at: "2026-12-02T19:00:00Z", ends_at: "2026-12-02T22:00:00Z" },
      ],
    }
    const actionAt = (when: string) => getEventNextAction("org", multi, Date.parse(when)).kind
    expect(actionAt("2026-12-04T12:00:00Z")).toBe("sales")
    expect(actionAt("2026-12-05T22:15:00Z")).toBe("door")
    expect(actionAt("2026-12-06T04:00:00Z")).toBe("door")
    expect(actionAt("2026-12-06T04:00:00.001Z")).toBe("results")
    expect(getWorkspaceNextAction("org", [draft, multi], Date.parse("2026-12-06T03:00:00Z")).kind).toBe("door")
  })

  it("uses the event or venue time zone and never sends a cancelled event to sales or Door", () => {
    const later = { ...today, starts_at: "2026-12-05T01:00:00Z", ends_at: "2026-12-05T04:00:00Z" }
    const evening = Date.parse("2026-12-04T23:00:00Z")
    expect(getEventNextAction("org", { ...later, tz: "UTC" }, evening).kind).toBe("sales")
    expect(getEventNextAction("org", { ...later, tz: "invalid", venues: { tz: "Africa/Mbabane" } }, evening).kind).toBe("door")
    expect(getEventNextAction("org", { ...today, cancelled_at: "2026-12-04T09:00:00Z" }, now).kind).toBe("overview")
    expect(getEventNextAction("org", { ...past, status: "cancelled" }, now).kind).toBe("overview")
    expect(getEventNextAction("org", { ...past, status: "archived" }, now).kind).toBe("results")
  })

  it("shows one workspace action and prioritizes the live door and latest draft", () => {
    expect(getWorkspaceNextAction("org", [], now).href).toBe("/orgs/org/events/new")
    expect(getWorkspaceNextAction("org", [sale, draft, today], now).kind).toBe("door")
    expect(getWorkspaceNextAction("org", [sale, draft], now).kind).toBe("draft")
    const older = { ...draft, id: "older", updated_at: "2026-12-03T06:00:00Z" }
    const newer = { ...draft, id: "newer", updated_at: "2026-12-04T06:00:00Z" }
    expect(getWorkspaceNextAction("org", [older, newer], now).href).toContain("/newer/")
  })
})

it("routes review fixes to the correct setup or workspace screen", () => {
  expect(getReadinessAction({ key: "date", step: "schedule" }, "org", "event")?.href).toBe("?step=schedule")
  expect(getReadinessAction({ key: "payout", step: "finance" }, "org", "event")?.href).toBe("/orgs/org/payouts/accounts")
  expect(getReadinessAction({ key: "staff", step: "staff" }, "org", "event")?.href).toBe("/orgs/org/events/event/staff")
  expect(getReadinessAction({ key: "unknown" }, "org", "event")).toBeNull()
})
