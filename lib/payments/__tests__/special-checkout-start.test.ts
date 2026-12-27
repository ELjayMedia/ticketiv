import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({
  rows: {} as Record<string, unknown>,
  transactionsOpen: vi.fn(),
  providerAvailable: vi.fn(),
  attempt: vi.fn(),
  completeForBuyer: vi.fn(),
}))

vi.mock("@/lib/env", () => ({ APP_URL: "https://tickets.example.test" }))
vi.mock("@/lib/events/lifecycle-server", () => ({ assertEventTransactionsOpen: f.transactionsOpen }))
vi.mock("@/lib/payments/availability", () => ({ assertPaymentProviderAvailableForEvent: f.providerAvailable }))
vi.mock("@/lib/payments", () => ({ createPaymentAttempt: f.attempt }))
vi.mock("@/lib/payments/special-checkout", () => ({ completeSpecialCheckoutForBuyer: f.completeForBuyer }))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const query: Record<string, unknown> = {}
      for (const method of ["select", "eq", "order", "limit"]) query[method] = () => query
      query.maybeSingle = async () => ({ data: f.rows[table] ?? null, error: null })
      return query
    },
  }),
}))

import { SpecialCheckoutUnavailableError, startSpecialCheckoutPayment } from "@/lib/payments/special-checkout-start"

const later = () => new Date(Date.now() + 3_600_000).toISOString()
const listing = () => ({
  status: "active",
  listing_expires_at: later(),
  order_items: { ticket_type_id: "type-1", ticket_types: { event_id: "event-1" } },
})
const offer = () => ({ status: "offered", offer_expires_at: later(), event_id: "event-1", ticket_type_id: "type-1" })
const createCheckout = vi.fn()
const start = (kind: "resale_checkout" | "waitlist_checkout") =>
  startSpecialCheckoutPayment({ kind, subjectId: "subject-1", buyerId: "buyer-1", createCheckout })

beforeEach(() => {
  vi.resetAllMocks()
  f.rows = { resale_listings: listing(), waitlists: offer() }
  createCheckout.mockResolvedValue({ orderId: "order-1", paymentId: "payment-1" })
  f.attempt.mockResolvedValue({ payment: { checkoutUrl: "https://checkout.paystack.com/abc" } })
})

describe("starting a resale or waitlist payment (TICK-465)", () => {
  it.each([
    ["resale_checkout", "/resale/checkout/subject-1"],
    ["waitlist_checkout", "/checkout/waitlist/subject-1"],
  ] as const)("%s sends the buyer to Paystack, tied to its payment", async (kind, path) => {
    await expect(start(kind)).resolves.toBe("https://checkout.paystack.com/abc")
    expect(f.attempt).toHaveBeenCalledWith({
      orderId: "order-1",
      provider: "paystack",
      userId: "buyer-1",
      returnUrl: `https://tickets.example.test${path}?orderId=order-1&paymentId=payment-1`,
      special: { paymentId: "payment-1", eventId: "event-1", ticketTypeId: "type-1" },
    })
  })

  it("reuses the buyer's unpaid checkout instead of making a second order", async () => {
    f.rows.payments = { id: "payment-old", order_id: "order-old" }
    f.completeForBuyer.mockResolvedValue({ ok: false, reason: "not_successful" })
    await start("waitlist_checkout")
    expect(createCheckout).not.toHaveBeenCalled()
    expect(f.attempt).toHaveBeenCalledWith(expect.objectContaining({ orderId: "order-old" }))
  })

  it("never charges again when an earlier attempt was paid", async () => {
    f.rows.payments = { id: "payment-old", order_id: "order-old" }
    f.completeForBuyer.mockResolvedValue({ ok: true })
    await expect(start("resale_checkout")).resolves.toBe("/tickets?resale=completed")
    expect(f.attempt).not.toHaveBeenCalled()
  })

  it("stops when an earlier payment does not match", async () => {
    f.rows.payments = { id: "payment-old", order_id: "order-old" }
    f.completeForBuyer.mockResolvedValue({ ok: false, reason: "mismatch" })
    await expect(start("resale_checkout")).rejects.toBeInstanceOf(SpecialCheckoutUnavailableError)
    expect(f.attempt).not.toHaveBeenCalled()
  })

  it.each([
    ["a sold listing", "resale_checkout", "resale_listings", { ...listing(), status: "sold" }],
    ["an expired listing", "resale_checkout", "resale_listings", { ...listing(), listing_expires_at: "2020-01-01T00:00:00Z" }],
    ["a missing listing", "resale_checkout", "resale_listings", null],
    ["a waitlist entry with no offer", "waitlist_checkout", "waitlists", { ...offer(), status: "active" }],
    ["an expired offer", "waitlist_checkout", "waitlists", { ...offer(), offer_expires_at: "2020-01-01T00:00:00Z" }],
  ] as const)("refuses %s before creating an order", async (_name, kind, table, row) => {
    f.rows[table] = row
    await expect(start(kind)).rejects.toBeInstanceOf(SpecialCheckoutUnavailableError)
    expect(createCheckout).not.toHaveBeenCalled()
  })

  it("creates no order when sales are closed or Paystack is unavailable", async () => {
    f.transactionsOpen.mockRejectedValueOnce(new Error("closed"))
    await expect(start("resale_checkout")).rejects.toThrow("closed")
    f.providerAvailable.mockRejectedValueOnce(new Error("unavailable"))
    await expect(start("resale_checkout")).rejects.toThrow("unavailable")
    expect(createCheckout).not.toHaveBeenCalled()
  })
})
