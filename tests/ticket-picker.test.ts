// @vitest-environment jsdom
// Ticket picker (Eventbrite-style "Get tickets" step): loads live
// availability, builds a multi-type cart within limits, and posts it to
// the seat-hold action. Also covers the ?tickets=1 deep-link reopen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { TicketPickerData } from "@/app/(focused)/events/[id]/actions"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const nav = vi.hoisted(() => ({ search: "", replace: vi.fn() }))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: nav.replace, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/events/launch-night",
}))
vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }))

const GA = "00000000-0000-4000-8000-0000000000a1"
const VIP = "00000000-0000-4000-8000-0000000000b2"
const PAUSED = "00000000-0000-4000-8000-0000000000c3"

const actions = vi.hoisted(() => ({
  loadTicketPickerAction: vi.fn(),
  createSeatHoldAction: vi.fn(),
}))
vi.mock("@/app/(focused)/events/[id]/actions", () => actions)

import {
  InlineTicketPicker,
  TicketPickerProvider,
  useTicketPicker,
} from "@/components/quiet/screens/event-detail/ticket-picker"

// createElement passes children positionally; loosen the required prop.
const Provider = TicketPickerProvider as React.ComponentType<
  Omit<React.ComponentProps<typeof TicketPickerProvider>, "children"> & { children?: React.ReactNode }
>

function OpenButton({ typeId, inline }: { typeId?: string; inline?: boolean }) {
  const picker = useTicketPicker()
  return React.createElement("button", { id: "open", onClick: () => inline ? picker.jumpToInline() : picker.open(typeId) }, "Get tickets")
}

let root: Root
let container: HTMLDivElement

async function mount(typeId?: string, inline = false) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root.render(
      React.createElement(
        Provider,
        {
          eventSlug: "launch-night",
          eventUuid: "00000000-0000-4000-8000-000000000401",
          eventTitle: "Launch Night",
          eventWhenLabel: "Sat 7 Feb · 16:00",
        },
        React.createElement(OpenButton, { typeId, inline }),
        inline ? React.createElement(InlineTicketPicker, { onVisibleChange: vi.fn() }) : null,
      ),
    )
  })
}

function dialog() {
  return document.body.querySelector('[role="dialog"]') as HTMLElement | null
}

function cartValue() {
  return (document.body.querySelector('input[name="items"]') as HTMLInputElement | null)?.value
}

function increase(name: string) {
  const group = document.body.querySelector(`[aria-label="${name} quantity"]`)!
  const button = group.querySelector('[aria-label="Increase"]') as HTMLButtonElement
  act(() => button.click())
  return button
}

const ticketTypes: TicketPickerData["ticketTypes"] = [
  { id: GA, name: "General", priceMinor: 10000, currency: "SZL", remaining: 100, perUserLimit: null, perOrderLimit: 2, salesStatus: "on_sale" },
  { id: VIP, name: "VIP", priceMinor: 30000, currency: "SZL", remaining: 1, perUserLimit: null, perOrderLimit: null, salesStatus: "on_sale" },
  { id: PAUSED, name: "Early bird", priceMinor: 5000, currency: "SZL", remaining: 10, perUserLimit: null, perOrderLimit: null, salesStatus: "paused" },
]

function mockAvailability(dayByTicketType: TicketPickerData["dayByTicketType"] = {}) {
  actions.loadTicketPickerAction.mockResolvedValue({ ticketTypes, dayByTicketType } satisfies TicketPickerData)
}

beforeEach(() => {
  nav.search = ""
  nav.replace.mockReset()
  actions.loadTicketPickerAction.mockReset()
  actions.createSeatHoldAction.mockReset()
  actions.createSeatHoldAction.mockResolvedValue(undefined)
  mockAvailability()
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ""
})

describe("TicketPicker", () => {
  it("builds a multi-type cart capped by per-type limits", async () => {
    await mount()
    await act(async () => (document.getElementById("open") as HTMLButtonElement).click())

    expect(dialog()?.textContent).toContain("Launch Night")
    expect(cartValue()).toBe("")
    expect(dialog()?.textContent).toContain("Select tickets")

    increase("General")
    const gaInc = increase("General")
    expect(gaInc.disabled).toBe(true) // per-order limit of 2
    const vipInc = increase("VIP")
    expect(vipInc.disabled).toBe(true) // only 1 left

    expect(cartValue()).toBe(`${GA}:2,${VIP}:1`)
    // Paused type is shown but cannot be added.
    expect(document.body.querySelector('[aria-label="Early bird quantity"]')).toBeNull()
    expect(dialog()?.textContent).toContain("Sales paused")
    // Buyers pay the ticket subtotal: 2×100 + 1×300 = 500. No fee or VAT is
    // added, because the order RPC charges total_cents = subtotal_cents.
    expect(dialog()?.textContent).toContain("Check out")
    expect(dialog()?.textContent).toContain("Total · 3 tickets")
    expect(dialog()?.textContent).toMatch(/500/)
    expect(dialog()?.textContent).not.toMatch(/Booking fee|VAT/)
  })

  it("preselects the ticket type the buyer tapped", async () => {
    await mount(VIP)
    await act(async () => (document.getElementById("open") as HTMLButtonElement).click())
    expect(cartValue()).toBe(`${VIP}:1`)
  })

  const friday = { id: "friday", label: "Fri 6 Feb", startsAt: "2026-02-06T16:00:00+02:00" }

  it("shows and preselects the general ticket the buyer tapped on a mixed event", async () => {
    mockAvailability({ [VIP]: friday })
    await mount(GA)
    await act(async () => (document.getElementById("open") as HTMLButtonElement).click())

    expect(dialog()?.querySelector('button[aria-pressed="true"]')?.textContent).toBe("General tickets")
    expect(dialog()?.querySelector('[aria-label="General quantity"]')).not.toBeNull()
    expect(cartValue()).toBe(`${GA}:1`)
  })

  it("opens the tapped day without adding a day-specific ticket until the buyer chooses a quantity", async () => {
    mockAvailability({ [VIP]: friday })
    await mount(VIP)
    await act(async () => (document.getElementById("open") as HTMLButtonElement).click())

    expect(dialog()?.querySelector('button[aria-pressed="true"]')?.textContent).toBe(friday.label)
    expect(cartValue()).toBe("")
    increase("VIP")
    expect(cartValue()).toBe(`${VIP}:1`)
    expect(dialog()?.querySelector('[aria-label="Selected tickets"]')?.textContent).toContain("Fri 6 Feb only")
  })

  it("reopens from ?tickets=1 with the cart and notice, then cleans the URL", async () => {
    nav.search = `tickets=1&items=${encodeURIComponent(`${GA}:5`)}&hold_failed=1`
    await mount()
    await act(async () => {})

    expect(dialog()?.textContent).toContain("couldn't reserve your tickets")
    expect(cartValue()).toBe(`${GA}:2`) // clamped to the live per-order limit
    expect(nav.replace).toHaveBeenCalledWith("/events/launch-night", { scroll: false })
  })
})


describe("inline mobile tickets", () => {
  const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView")
  const scrollToTickets = vi.fn()

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollToTickets })
    // jsdom does not lay out elements. Emulate a visible mobile section and
    // leave the default result on other elements.
    const original = HTMLElement.prototype.getClientRects
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
      return this.id === "event-tickets" ? [{ width: 360, height: 150 }] as unknown as DOMRectList : original.call(this)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    scrollToTickets.mockClear()
    if (originalScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScroll)
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView")
  })

  async function jump() {
    await act(async () => (document.getElementById("open") as HTMLButtonElement).click())
  }

  it("focuses the in-page section, preserves selections on a second jump and submits the same seat-hold cart", async () => {
    await mount(undefined, true)
    expect(actions.loadTicketPickerAction).not.toHaveBeenCalled()
    await jump()
    expect(dialog()).toBeNull()
    expect(document.activeElement?.textContent).toBe("Tickets")
    expect(scrollToTickets).toHaveBeenCalledTimes(1)
    expect(cartValue()).toBe("")
    increase("General")
    increase("VIP")
    await jump()
    expect(cartValue()).toBe(`${GA}:1,${VIP}:1`)
    expect(actions.loadTicketPickerAction).toHaveBeenCalledTimes(1)
    expect(container.querySelector('form [aria-live="polite"]')?.textContent).toMatch(/Total · 2 tickets.*400/)
    await act(async () => {
      ;(container.querySelector('button[type="submit"]') as HTMLButtonElement).click()
    })
    const formData = actions.createSeatHoldAction.mock.calls[0][0] as FormData
    expect(formData.get("eventSlug")).toBe("launch-night")
    expect(formData.get("items")).toBe(`${GA}:1,${VIP}:1`)
  })

  it("restores the mobile edit link and failed hold notice inline, clamped to live limits", async () => {
    nav.search = `tickets=1&items=${encodeURIComponent(`${GA}:5`)}&hold_failed=1`
    await mount(undefined, true)
    expect(dialog()).toBeNull()
    expect(cartValue()).toBe(`${GA}:2`)
    expect(container.querySelector("#event-tickets [role=alert]")?.textContent).toContain("couldn't reserve your tickets")
    expect(nav.replace).toHaveBeenCalledWith("/events/launch-night", { scroll: false })
  })

  it("does not offer checkout on a sold-out event and offers the waitlist instead", async () => {
    actions.loadTicketPickerAction.mockResolvedValueOnce({
      ticketTypes: [{ ...ticketTypes[0], remaining: 0 }],
      dayByTicketType: {},
    } satisfies TicketPickerData)
    await mount(undefined, true)
    await jump()
    expect(container.querySelector('button[type="submit"]')).toBeNull()
    expect(container.querySelector('a[href^="/waitlist"]')?.textContent).toContain("Join waitlist")
  })
})
