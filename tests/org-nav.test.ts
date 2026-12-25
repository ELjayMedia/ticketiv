import { describe, expect, it } from "vitest"
import { ORG_NAV_ITEMS, isOrgNavItemActive, visibleOrgNavItems, workspaceOrgNavItems } from "@/components/quiet/shell/org-nav"

const labels = (items: { label: string }[]) => items.map((i) => i.label)
const item = (label: string) => ORG_NAV_ITEMS.find((i) => i.label === label)!

describe("organizer workspace navigation", () => {
  it("shows owners every workspace section, including Settings", () => {
    expect(labels(visibleOrgNavItems({ role: "manager", storedRole: "organizer_owner", isPlatformAdmin: false }))).toEqual([
      "Dashboard", "Events", "Series", "Bookings", "Finance", "Payouts", "Team", "Settings",
    ])
  })

  it("hides owner-only Settings from admins (who do see money pages), and shows platform admins everything", () => {
    expect(labels(visibleOrgNavItems({ role: "manager", storedRole: "organizer_admin", isPlatformAdmin: false }))).toEqual([
      "Dashboard", "Events", "Series", "Bookings", "Finance", "Payouts", "Team",
    ])
    expect(labels(visibleOrgNavItems({ role: "manager", storedRole: null, isPlatformAdmin: true }))).toContain("Settings")
  })

  it("gives finance a money-only menu", () => {
    expect(labels(visibleOrgNavItems({ role: "finance", storedRole: "finance", isPlatformAdmin: false }))).toEqual([
      "Dashboard", "Finance", "Payouts",
    ])
  })

  it("gives door staff their events and the scanner", () => {
    expect(labels(visibleOrgNavItems({ role: "staff", storedRole: "organizer_staff", isPlatformAdmin: false }))).toEqual([
      "Events", "Scan",
    ])
  })

  it("gives scanners only the scanner, which opens /scan", () => {
    const items = visibleOrgNavItems({ role: "scanner", storedRole: null, isPlatformAdmin: false })
    expect(labels(items)).toEqual(["Scan"])
    expect(items[0].href).toBe("/scan")
  })

  it("shows a single Money entry to roles already allowed to open both pages", () => {
    const owner = workspaceOrgNavItems({ role: "manager", storedRole: "organizer_owner", isPlatformAdmin: false })
    expect(labels(owner)).toEqual(["Dashboard", "Events", "Series", "Bookings", "Money", "Team", "Settings"])
    const finance = workspaceOrgNavItems({ role: "finance", storedRole: "finance", isPlatformAdmin: false })
    expect(labels(finance)).toEqual(["Dashboard", "Money"])
    const money = finance.find(({ label }) => label === "Money")!
    expect(money.path).toBe("finance")
    expect(isOrgNavItemActive(money, "o1", "/orgs/o1/finance")).toBe(true)
    expect(isOrgNavItemActive(money, "o1", "/orgs/o1/payouts/accounts")).toBe(true)
    expect(isOrgNavItemActive(money, "o2", "/orgs/o1/payouts")).toBe(false)
    const staff = workspaceOrgNavItems({ role: "staff", storedRole: "organizer_staff", isPlatformAdmin: false })
    expect(labels(staff)).toEqual(["Events", "Scan"])
    const scanner = workspaceOrgNavItems({ role: "scanner", storedRole: null, isPlatformAdmin: false })
    expect(labels(scanner)).toEqual(["Scan"])
    expect(scanner[0].href).toBe("/scan")
  })

  it("marks the section for nested pages as active", () => {
    expect(isOrgNavItemActive(item("Events"), "o1", "/orgs/o1/events/e1/orders")).toBe(true)
    expect(isOrgNavItemActive(item("Dashboard"), "o1", "/orgs/o1/onboarding")).toBe(true)
    expect(isOrgNavItemActive(item("Settings"), "o1", "/orgs/o1/profile")).toBe(true)
    expect(isOrgNavItemActive(item("Payouts"), "o1", "/orgs/o1/payouts/accounts")).toBe(true)
    expect(isOrgNavItemActive(item("Bookings"), "o1", "/orgs/o1/venue-enquiries/q1")).toBe(true)
    expect(isOrgNavItemActive(item("Bookings"), "o1", "/orgs/o1/artist-bookings")).toBe(true)
  })

  it("does not confuse sections that share a prefix or another org", () => {
    expect(isOrgNavItemActive(item("Events"), "o1", "/orgs/o1/events-archive")).toBe(false)
    expect(isOrgNavItemActive(item("Events"), "o1", "/orgs/o2/events")).toBe(false)
  })
})
