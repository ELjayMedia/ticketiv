import { describe, expect, it } from "vitest"
import { getHomeQueue, queueMatchesTeam } from "@/components/super-admin/home-queue-view"

describe("super-admin Home queue defaults", () => {
  it("shows the appropriate team for staff and all work for owner and read-only", () => {
    expect(getHomeQueue("support_admin", undefined)).toEqual({ active: "team", team: "Support" })
    expect(getHomeQueue("finance_admin", undefined)).toEqual({ active: "team", team: "Money" })
    expect(getHomeQueue("event_ops_admin", undefined)).toEqual({ active: "team", team: "Events" })
    expect(getHomeQueue("super_admin", undefined).active).toBe("all")
    expect(getHomeQueue("read_only_admin", "team").active).toBe("all")
  })

  it("honors All, Mine, and the existing queue deep links for every role", () => {
    for (const role of ["super_admin", "read_only_admin", "support_admin", "finance_admin", "event_ops_admin"] as const) {
      for (const view of ["all", "mine", "payments", "delivery", "refunds", "payouts", "reconciliation", "scanners", "duplicates"] as const) {
        expect(getHomeQueue(role, view).active).toBe(view)
      }
    }
  })

  it("uses the current queue ownership rather than reclassifying shared work", () => {
    expect(queueMatchesTeam("duplicates", "Support")).toBe(true)
    expect(queueMatchesTeam("duplicates", "Events")).toBe(false)
    expect(queueMatchesTeam("refunds", "Money")).toBe(true)
    expect(queueMatchesTeam("scanners", "Events")).toBe(true)
    expect(queueMatchesTeam("delivery")).toBe(false)
  })
})
