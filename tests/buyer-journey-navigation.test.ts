// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const nav = vi.hoisted(() => ({ pathname: "/friends", refresh: vi.fn() }))
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: nav.refresh }),
}))

import { DiscoverFilterChips } from "@/components/quiet/screens/discover/discover-filter-chips"
import { MobileTabBar } from "@/components/quiet/shell/mobile-shell"
import { OrderConfirmation } from "@/components/quiet/screens/confirmation/order-confirmation"
import { CheckPaymentStatusButton } from "@/components/quiet/screens/confirmation/realtime-order-status"

function page(text: string) {
  const doc = document.createElement("div")
  doc.innerHTML = text
  return doc
}

const order = {
  id: "order-id",
  orderNumber: "123456",
  state: "paid" as const,
  headline: "You're going.",
  statusNote: "Tickets issued",
  eventTitle: "Test show",
  eventPhoto: "/event.png",
  whenDate: "12 Dec",
  whenTime: "18:00",
  ticketTypeName: "General",
  quantity: 1,
  totalMinor: 15000,
  currency: "SZL" as const,
  paymentDescription: "Paid",
  receiptEmail: "test@example.com",
  eventSlug: "test-show",
  firstTicketId: "ticket-id",
  eventId: "event-id",
}

describe("shorter buyer navigation", () => {
  it("starts with Upcoming and a closed filter panel without removing discovery destinations", () => {
    const doc = page(renderToStaticMarkup(createElement(DiscoverFilterChips)))
    const details = doc.querySelector("details")!
    expect(details.open).toBe(false)
    expect(doc.querySelector("a")?.getAttribute("href")).toBe("/search?when=upcoming")
    expect(details.querySelector("summary")?.textContent).toContain("Filters")
    const targets = [...details.querySelectorAll("a")].map((a) => a.getAttribute("href"))
    expect(targets).toEqual(expect.arrayContaining([
      "/search?when=tonight", "/search?when=weekend", "/search?when=week",
      "/search?past=1", "/search?category=Music", "/search?onlyFree=1",
      "/search?filters=1", "/artists", "/venues", "/calendar",
    ]))
  })

  it("treats Friends as part of You and preserves checkout's focused layout", () => {
    nav.pathname = "/friends/requests"
    const doc = page(renderToStaticMarkup(createElement(MobileTabBar)))
    expect([...doc.querySelectorAll("nav a")].map((a) => a.textContent)).toEqual(["Discover", "My Tickets", "You"])
    expect(doc.querySelector("[aria-current=page]")?.getAttribute("href")).toBe("/me")
    nav.pathname = "/events/test-show/checkout"
    expect(renderToStaticMarkup(createElement(MobileTabBar))).toBe("")
  })
})

describe("order confirmation by payment state", () => {
  it("gives issued tickets a direct link and leaves the Event guide available", () => {
    const doc = page(renderToStaticMarkup(createElement(OrderConfirmation, { order })))
    expect(doc.querySelector('a[href="/tickets/ticket-id"]')?.textContent).toContain("View my ticket")
    expect(doc.querySelector('a[href="/tickets/event/event-id"]')?.textContent).toContain("Event guide")
  })

  it("never shows a ticket that has not been issued or a payment retry while pending", () => {
    const pending = page(renderToStaticMarkup(createElement(OrderConfirmation, {
      order: { ...order, state: "pending", firstTicketId: "" },
    })))
    expect(pending.querySelector("button")?.textContent).toContain("Check payment status")
    expect(pending.querySelector('a[href^="/events/"], a[href="/tickets/ticket-id"]')).toBeNull()

    const issuing = page(renderToStaticMarkup(createElement(OrderConfirmation, {
      order: { ...order, firstTicketId: "" },
    })))
    expect(issuing.textContent).toContain("Your ticket isn’t ready to open yet.")
    expect(issuing.querySelector('a[href="/tickets/"]')).toBeNull()
  })

  it("sends failed orders back to ticket selection rather than checkout without a hold", () => {
    const doc = page(renderToStaticMarkup(createElement(OrderConfirmation, {
      order: { ...order, state: "failed" },
    })))
    expect(doc.querySelector('a[href="/events/test-show?tickets=1"]')?.textContent).toContain("Try again")
  })

  it("refreshes the existing order page when checking payment status", async () => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const previous = env.IS_REACT_ACT_ENVIRONMENT
    env.IS_REACT_ACT_ENVIRONMENT = true
    const doc = document.createElement("div")
    document.body.appendChild(doc)
    const root = createRoot(doc)
    try {
      nav.refresh.mockClear()
      await act(async () => root.render(createElement(CheckPaymentStatusButton)))
      await act(async () => doc.querySelector("button")?.click())
      expect(nav.refresh).toHaveBeenCalledOnce()
    } finally {
      await act(async () => root.unmount())
      doc.remove()
      env.IS_REACT_ACT_ENVIRONMENT = previous
    }
  })
})
