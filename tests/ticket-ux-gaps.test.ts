import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { printableTicketRows } from "@/lib/mappers/tickets"
import type { MyTicketsView } from "@/lib/schemas/views"

const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8")

const DAY = 864e5
const now = Date.parse("2027-03-10T12:00:00Z")
const base: MyTicketsView = {
  order_id: "e2dae5a1-0000-4000-8000-000000000001",
  buyer_id: "00000000-0000-4000-8000-0000000000ee",
  order_status: "paid",
  ordered_at: null,
  order_item_id: "11111111-0000-4000-8000-000000000001",
  ticket_code: "400cac09-87d4-4dba-b025-821cedfadd45",
  checked_in_at: null,
  revoked_at: null,
  ticket_type_id: null,
  ticket_type_name: "General",
  price_cents: 45000,
  currency: "SZL",
  event_id: "00000000-0000-4000-8000-000000000401",
  event_title: "Sundown Sessions",
  event_slug: "sundown-sessions",
  city: null,
  cover_image_url: null,
  venue_name: "Eplazini",
  venue_address: null,
  event_starts_at: new Date(now + 4 * DAY).toISOString(),
  order_item_status: "issued",
  refunded_at: null,
  transferred_from_order_item_id: null,
}
const row = (id: string, patch: Partial<MyTicketsView>): MyTicketsView => ({
  ...base,
  order_item_id: `11111111-0000-4000-8000-00000000000${id}`,
  ...patch,
})

describe("Download all tickets (/tickets/print)", () => {
  it("prints only upcoming tickets that are valid for entry, soonest first", () => {
    const later = row("1", { event_starts_at: new Date(now + 9 * DAY).toISOString() })
    const sooner = row("2", { event_starts_at: new Date(now + 2 * DAY).toISOString() })
    const used = row("3", { checked_in_at: new Date(now).toISOString(), order_item_status: "checked_in" })
    const transferred = row("4", { order_item_status: "transferred" })
    const past = row("5", { event_starts_at: new Date(now - 30 * DAY).toISOString() })

    const ids = printableTicketRows([later, used, past, sooner, transferred], now).map((r) => r.order_item_id)
    expect(ids).toEqual([sooner.order_item_id, later.order_item_id])
  })

  it("orders day-specific tickets by their own session", () => {
    const day2 = row("1", { admission_starts_at: new Date(now + 5 * DAY).toISOString() })
    const day1 = row("2", { admission_starts_at: new Date(now + 4 * DAY).toISOString() })
    expect(printableTicketRows([day2, day1], now).map((r) => r.order_item_id)).toEqual([
      day1.order_item_id,
      day2.order_item_id,
    ])
  })

  it("is what the My tickets download button opens, not a print of the list", () => {
    const myTickets = read("components/quiet/screens/tickets/my-tickets.tsx")
    expect(myTickets).toContain('href="/tickets/print"')
    expect(myTickets).not.toContain("window.print()")
  })
})

describe("My tickets search", () => {
  it("filters the Past tab and the featured ticket, not just Upcoming", () => {
    const myTickets = read("components/quiet/screens/tickets/my-tickets.tsx")
    expect(myTickets).toMatch(/groupTicketsByOrder\(_past\.filter\(\(t\) => matchesQuery\(t\.title\)\)\)/)
    expect(myTickets).toContain("_featured && featuredMatches &&")
  })
})

describe("Forwarded ticket link (/t/{token})", () => {
  const view = read("components/quiet/screens/tickets/ticket-view.tsx")
  const page = read("app/(focused)/t/[token]/page.tsx")

  it("opens as a guest and goes back to the event guide", () => {
    expect(page).toContain('viewer="guest"')
    expect(page).toContain("backHref={guestGuidePath(token)}")
  })

  it("hides owner-only actions from a guest", () => {
    expect(view).toContain("itemCanAct && isOwner && (")
    expect(view).toMatch(/\{isOwner && \(\s*<SheetRow\s+icon=\{isSaved/)
    expect(view).toMatch(/\{isOwner && \(\s*<SheetRow icon="receipt" href="\/orders"/)
  })
})

describe("Ticket screen", () => {
  const view = read("components/quiet/screens/tickets/ticket-view.tsx")

  it("hides Add to Wallet until a wallet signer exists, and never auto-opens print", () => {
    expect(view).toContain("walletAvailable = false")
    expect(view).toContain("{walletAvailable && isOwner && (")
    expect(view).not.toMatch(/setTimeout\(\(\) => \{\s*setNotice\(null\);\s*window\.print\(\);/)
  })

  it("keeps the screen awake while a valid ticket is open", () => {
    expect(view).toContain('.request("screen")')
    expect(view).toContain('addEventListener("visibilitychange", acquire)')
  })
})

describe("Order link page", () => {
  it("is not indexed by search engines", () => {
    expect(read("app/(focused)/o/[token]/page.tsx")).toContain("robots: { index: false, follow: false }")
  })
})
