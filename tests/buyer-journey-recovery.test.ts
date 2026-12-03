import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ticketSelectionHref } from "@/lib/checkout/cart"
import { OrdersScreen } from "@/components/quiet/screens/orders/orders-screen"

describe("buyer journey recovery", () => {
  it("returns expired holds to ticket selection with the cart but no old hold code", () => {
    const path = ticketSelectionHref("summer show", [
      { ticketTypeId: "type-one", quantity: 2 },
      { ticketTypeId: "type-two", quantity: 1 },
    ], true)
    const url = new URL(path, "https://test.invalid")
    expect(url.pathname).toBe("/events/summer%20show")
    expect(url.searchParams.get("tickets")).toBe("1")
    expect(url.searchParams.get("hold_expired")).toBe("1")
    expect(url.searchParams.get("items")).toBe("type-one:2,type-two:1")
    expect(url.searchParams.has("hold")).toBe(false)
  })

  it("lets buyers reopen pending status and move directly from a paid order to its event tickets", () => {
    const order = {
      id: "pending-id",
      status: "awaiting_payment",
      total_cents: 15000, currency: "SZL",
      created_at: "2026-12-01T10:00:00Z", ticket_count: 0,
      event_id: "event-one", event_title: "Test show", event_slug: "test-show",
      event_starts_at: "2026-12-20T10:00:00Z", cover_image_url: null,
      venue_name: "Test venue",
    }
    const html = renderToStaticMarkup(createElement(OrdersScreen, {
      orders: [order, { ...order, id: "paid-id", status: "paid", event_id: "event-two", ticket_count: 1 }],
    }))
    expect(html).toMatch(/href="\/orders\/pending-id\/confirmation"[^>]*>Check payment status/)
    expect(html).toMatch(/href="\/orders\/paid-id\/confirmation"[^>]*>Order details/)
    expect(html).toMatch(/href="\/tickets\/event\/event-two"[^>]*>View tickets/)
  })
})

describe("custom event dates", () => {
  it("converts Eswatini date inputs into inclusive bounds and back", async () => {
    const { searchDateBound, searchDateInputValue } = await import("@/lib/search-date-range")
    expect(searchDateBound("2026-12-04")).toBe("2026-12-03T22:00:00.000Z")
    expect(searchDateBound("2026-12-04", true)).toBe("2026-12-04T21:59:59.999Z")
    expect(searchDateInputValue("2026-12-03T22:00:00.000Z")).toBe("2026-12-04")
    expect(searchDateBound("2026-02-30")).toBeNull()
    expect(searchDateBound("")).toBeNull()
  })
})
