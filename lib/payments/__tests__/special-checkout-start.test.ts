import { beforeEach, describe, expect, it, vi } from "vitest"

// TICK-465: resale and waitlist checkouts must hand the buyer to Paystack,
// scoped to the listing or offer on the server, and only for the buyer's own
// unpaid order.

type Row = Record<string, any>

const fixture = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  updates: [] as { table: string; patch: Row; filters: Record<string, unknown> }[],
  createAttempt: vi.fn(),
}))

function query(table: string) {
  const filters: Record<string, unknown> = {}
  const rows = () => (fixture.tables[table] ?? []).filter((row) => Object.entries(filters).every(([k, v]) => row[k] === v))
  let patch: Row | null = null
  const builder: any = {
    select: () => builder,
    eq: (column: string, value: unknown) => {
      filters[column] = value
      return builder
    },
    update: (values: Row) => {
      patch = values
      return builder
    },
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => {
      if (patch) fixture.updates.push({ table, patch, filters: { ...filters } })
      return Promise.resolve({ data: patch ? null : rows(), error: null }).then(resolve)
    },
  }
  return builder
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query, rpc: vi.fn() }) }))
vi.mock("@/lib/payments", () => ({ createSpecialCheckoutPaymentAttempt: fixture.createAttempt }))
vi.mock("@/lib/notifications/ticket-delivery", () => ({ deliverTicketsForOrder: vi.fn() }))
vi.mock("@/lib/payments/paystack-config", () => ({ verifyPaystackTransaction: vi.fn() }))
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }))

import { startSpecialCheckoutPayment } from "@/lib/payments/special-checkout"

const BUYER = "buyer-1"
const RETURN = "https://uat.example.invalid/resale/checkout/listing-1?pending=1"

function seed() {
  fixture.tables = {
    payments: [
      { id: "pay-resale", order_id: "order-resale", status: "pending", payload: { kind: "resale_checkout", listing_id: "listing-1" } },
      { id: "pay-wait", order_id: "order-wait", status: "pending", payload: { kind: "waitlist_checkout", waitlist_id: "wl-1" } },
      { id: "pay-done", order_id: "order-done", status: "succeeded", payload: { kind: "resale_checkout", listing_id: "listing-1" } },
      { id: "pay-primary", order_id: "order-primary", status: "pending", payload: {} },
    ],
    orders: [
      { id: "order-resale", buyer_id: BUYER, status: "pending" },
      { id: "order-wait", buyer_id: BUYER, status: "pending" },
      { id: "order-done", buyer_id: BUYER, status: "pending" },
    ],
    resale_listings: [{ id: "listing-1", order_item_id: "item-1" }],
    order_items: [{ id: "item-1", ticket_type_id: "tt-resale", ticket_types: { event_id: "event-1" } }],
    waitlists: [{ id: "wl-1", event_id: "event-2", ticket_type_id: "tt-wait" }],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  fixture.updates = []
  seed()
  fixture.createAttempt.mockResolvedValue({
    reference: "paystack-ref",
    checkoutUrl: "https://checkout.paystack.com/test-access",
    amountCents: 1260,
    currency: "ZAR",
  })
})

describe("startSpecialCheckoutPayment (TICK-465)", () => {
  it("starts a Paystack payment for a resale checkout, scoped to the listing's event and ticket type", async () => {
    const result = await startSpecialCheckoutPayment({
      paymentId: "pay-resale",
      buyerId: BUYER,
      expectedKind: "resale_checkout",
      expectedSubjectId: "listing-1",
      returnUrl: RETURN,
    })

    expect(result).toEqual({ ok: true, checkoutUrl: "https://checkout.paystack.com/test-access", reference: "paystack-ref" })
    expect(fixture.createAttempt).toHaveBeenCalledWith({
      orderId: "order-resale",
      paymentId: "pay-resale",
      userId: BUYER,
      eventId: "event-1",
      ticketTypeId: "tt-resale",
      returnUrl: RETURN,
    })
  })

  it("starts a Paystack payment for a waitlist checkout, scoped to the offer's event and ticket type", async () => {
    const result = await startSpecialCheckoutPayment({
      paymentId: "pay-wait",
      buyerId: BUYER,
      expectedKind: "waitlist_checkout",
      expectedSubjectId: "wl-1",
      returnUrl: RETURN,
    })

    expect(result.ok).toBe(true)
    expect(fixture.createAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: "order-wait", paymentId: "pay-wait", eventId: "event-2", ticketTypeId: "tt-wait" }),
    )
  })

  it.each([
    ["another buyer's order", { paymentId: "pay-resale", buyerId: "someone-else" }, "not_owner"],
    ["a payment for a different listing", { paymentId: "pay-resale", expectedSubjectId: "listing-2" }, "not_found"],
    ["the wrong checkout kind", { paymentId: "pay-resale", expectedKind: "waitlist_checkout" as const }, "not_found"],
    ["a primary checkout payment", { paymentId: "pay-primary" }, "not_found"],
    ["a payment that already succeeded", { paymentId: "pay-done" }, "not_pending"],
    ["an unknown payment", { paymentId: "missing" }, "not_found"],
  ])("refuses %s without calling Paystack", async (_label, override, reason) => {
    const base = {
      paymentId: "pay-resale",
      buyerId: BUYER,
      expectedKind: "resale_checkout" as const,
      expectedSubjectId: "listing-1",
      returnUrl: RETURN,
    }
    const result = await startSpecialCheckoutPayment({ ...base, ...override })

    expect(result).toEqual({ ok: false, reason })
    expect(fixture.createAttempt).not.toHaveBeenCalled()
  })

  it("refuses an order that is no longer pending", async () => {
    fixture.tables.orders[0].status = "paid"
    const result = await startSpecialCheckoutPayment({
      paymentId: "pay-resale",
      buyerId: BUYER,
      expectedKind: "resale_checkout",
      expectedSubjectId: "listing-1",
      returnUrl: RETURN,
    })

    expect(result).toEqual({ ok: false, reason: "not_pending" })
    expect(fixture.createAttempt).not.toHaveBeenCalled()
  })

  it("refuses when the listing's event can't be found", async () => {
    fixture.tables.order_items = []
    const result = await startSpecialCheckoutPayment({
      paymentId: "pay-resale",
      buyerId: BUYER,
      expectedKind: "resale_checkout",
      expectedSubjectId: "listing-1",
      returnUrl: RETURN,
    })

    expect(result).toEqual({ ok: false, reason: "not_found" })
    expect(fixture.createAttempt).not.toHaveBeenCalled()
  })

  it("passes a Paystack initialisation failure up to the caller", async () => {
    fixture.createAttempt.mockRejectedValueOnce(new Error("Paystack unavailable"))
    await expect(
      startSpecialCheckoutPayment({
        paymentId: "pay-wait",
        buyerId: BUYER,
        expectedKind: "waitlist_checkout",
        expectedSubjectId: "wl-1",
        returnUrl: RETURN,
      }),
    ).rejects.toThrow("Paystack unavailable")
  })
})
