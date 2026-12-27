import fs from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

// Ticketiv offers no resale for now (Lethu, 27 Dec 2026). Every resale entry
// point is hidden, and the resale pages and actions stay unreachable even if
// the resale_enabled flag is switched on, until RESALE_OFFERED comes back.

const root = path.resolve(__dirname, "..")
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8")

const flags = vi.hoisted(() => ({ rows: [] as { key: string; enabled: boolean }[] }))

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: () => ({
        is: async () => ({ data: flags.rows, error: null }),
        eq: () =>
          table === "feature_flag_exclusions"
            ? Promise.resolve({ data: [], error: null })
            : { maybeSingle: async () => ({ data: { org_id: "org-1" }, error: null }) },
      }),
    }),
  }),
}))
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache: (fn: unknown) => fn,
}))

import { RESALE_OFFERED } from "@/lib/resale-availability"
import { assertFeatureEnabled, isFeatureEnabled } from "@/lib/feature-flags"
import { ACCOUNT_NAV, isAccountPath } from "@/components/quiet/shell/account-nav"

beforeEach(() => {
  flags.rows = [
    { key: "resale_enabled", enabled: true },
    { key: "waitlist_enabled", enabled: true },
  ]
})

describe("resale is not offered", () => {
  it("is switched off as a product decision", () => {
    expect(RESALE_OFFERED).toBe(false)
  })

  it("keeps resale closed even when the platform flag is on", async () => {
    await expect(isFeatureEnabled("resale_enabled")).resolves.toBe(false)
    await expect(isFeatureEnabled("resale_enabled", { eventId: "event-1" })).resolves.toBe(false)
    await expect(assertFeatureEnabled("resale_enabled")).rejects.toThrow(/not available/i)
  })

  it("leaves other flags working as before", async () => {
    await expect(isFeatureEnabled("waitlist_enabled")).resolves.toBe(true)
  })

  it("drops Resale from the account menu", () => {
    const hrefs = ACCOUNT_NAV.flatMap((group) => group.items.map((item) => item.href))
    expect(hrefs).not.toContain("/resale")
    expect(isAccountPath("/resale")).toBe(false)
  })

  it("gates every page, action and route of the resale flow on the flag", () => {
    const gated = [
      "app/(consumer)/resale/page.tsx",
      "app/(consumer)/resale/actions.ts",
      "app/(consumer)/resale/checkout/[listingId]/page.tsx",
      "app/(consumer)/resale/checkout/[listingId]/actions.ts",
      "app/(focused)/tickets/[id]/resale/page.tsx",
    ]
    for (const file of gated) {
      expect(read(file), file).toMatch(/(isFeatureEnabled|assertFeatureEnabled)\("resale_enabled"/)
    }
  })

  it("shows no resale link on fan screens unless resale is offered", () => {
    const screens = [
      "components/quiet/screens/tickets/my-tickets.tsx",
      "components/quiet/screens/tickets/ticket-view.tsx",
      "components/quiet/screens/profile/profile-screen.tsx",
    ]
    for (const file of screens) {
      const lines = read(file).split("\n")
      const links = lines
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => /href=\{?[`"]\/resale|\/resale`\}|href: "\/resale"/.test(line))
      expect(links.length, file).toBeGreaterThan(0)
      for (const { i } of links) {
        const before = lines.slice(Math.max(0, i - 12), i).join("\n")
        expect(before, `${file}:${i + 1}`).toContain("RESALE_OFFERED")
      }
    }
  })

  it("doesn't describe resale as offered in help, terms, refunds or the sold-out notice", () => {
    const copy: [string, string][] = [
      ["components/quiet/screens/event-detail/sold-out-resale-notice.tsx", "Only buy resale tickets on Ticketiv."],
      ["app/(consumer)/support/page.tsx", "only Ticketiv resales issue the buyer a fresh code"],
      ["app/(consumer)/terms/page.tsx", "transfer, resale and check-in tools"],
      ["app/(consumer)/refund-policy/page.tsx", "Where transfers or resale are enabled"],
    ]
    for (const [file, phrase] of copy) {
      const source = read(file)
      const at = source.indexOf(phrase)
      expect(at, file).toBeGreaterThan(-1)
      // The resale wording only appears in the RESALE_OFFERED branch.
      expect(source.slice(Math.max(0, at - 400), at), file).toContain("RESALE_OFFERED")
    }
  })

  it("points an old listing notice at the fan's tickets, not the hidden resale page", () => {
    const source = read("lib/data/attendee/notifications.ts")
    expect(source).toContain('actionHref: RESALE_OFFERED ? (explicitHref ?? "/resale") : "/tickets"')
  })
})
