import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * TICK-573 / TICK-577: who can open an order, see its payment and refund it.
 *
 * Two organisers sell side by side. The tables below are shared, and the
 * "session" client hides what the database hides from a signed-in person:
 * payments and refunds from everyone but the buyer, orders and tickets from
 * everyone but managers and door staff of that organisation (not finance).
 */
type Row = Record<string, any>
const s = vi.hoisted(() => ({
  user: "ann",
  tables: {} as Record<string, any[]>,
  paymentsRead: [] as string[],
  initiateRefund: vi.fn(),
}))

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`) },
  useRouter: () => ({ refresh: () => {} }),
}))
vi.mock("@/lib/payments/refunds", () => ({ initiateRefund: s.initiateRefund, reconcileRefund: vi.fn() }))
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => ({ id: s.user }) }))
vi.mock("@/lib/permissions-loader", () => ({
  loadUserPermissions: async (id: string) => ({
    permissions: { globalRoles: [], eventStaff: [], orgMemberships: s.tables.org_members.filter((m) => m.user_id === id) },
  }),
}))

const OPERATORS = ["organizer_owner", "organizer_admin", "organizer_staff"]
const roleIn = (org: string) => s.tables.org_members.find((m) => m.org_id === org && m.user_id === s.user)?.role
const orderOrg = (id: string) => s.tables.orders.find((o) => o.id === id)?.org_id

function visible(table: string, row: Row): boolean {
  if (table === "payments" || table === "refunds") return false
  if (table === "orders") return OPERATORS.includes(roleIn(row.org_id))
  if (table === "order_items") return OPERATORS.includes(roleIn(orderOrg(row.order_id)))
  return true
}

function client(name: "session" | "server") {
  return {
    auth: { getUser: async () => ({ data: { user: { id: s.user } } }) },
    from(table: string) {
      let rows = (s.tables[table] ?? []).filter((row) => name === "server" || visible(table, row))
      const value = (row: Row, path: string): any =>
        path.split(".").reduce<any>((at, key) => (Array.isArray(at) ? at.map((x) => x?.[key]) : at?.[key]), row)
      const hit = (row: Row, path: string, wanted: any[]) => {
        const found = value(row, path)
        return Array.isArray(found) ? found.flat().some((x) => wanted.includes(x)) : wanted.includes(found)
      }
      const done = () => {
        if (table === "payments") s.paymentsRead.push(...rows.map((row) => row.id))
        return rows
      }
      const one = async () => ({ data: done()[0] ?? null, error: null })
      const chain: any = {
        eq: (path: string, x: any) => { rows = rows.filter((row) => hit(row, path, [x])); return chain },
        in: (path: string, x: any[]) => { rows = rows.filter((row) => hit(row, path, x)); return chain },
        insert: (row: Row) => { rows = [{ id: `new-${table}`, ...row }]; s.tables[table] = [...(s.tables[table] ?? []), rows[0]]; return chain },
        maybeSingle: one,
        single: one,
        then: (ok: any, fail: any) => Promise.resolve({ data: done(), count: rows.length, error: null }).then(ok, fail),
      }
      for (const method of ["select", "order", "limit", "range", "or"]) chain[method] = () => chain
      return chain
    },
  }
}
vi.mock("@/lib/supabase-server", () => ({ createServerSupabaseClient: () => client("session") }))
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => client("server") }))

import { initiateRefundAction } from "@/app/orgs/[orgId]/events/[eventId]/orders/actions"
import { completeManualRefundAction } from "@/app/orgs/[orgId]/events/[eventId]/orders/[orderId]/refund-reconciliation-actions"
import OrderDetailPage from "@/app/orgs/[orgId]/events/[eventId]/orders/[orderId]/page"
import OrdersLayout from "@/app/orgs/[orgId]/events/[eventId]/orders/layout"

const open = async (orgId: string, eventId: string, orderId: string) => {
  await OrdersLayout({ children: null, params: Promise.resolve({ orgId, eventId }) })
  return renderToStaticMarkup(await OrderDetailPage({ params: Promise.resolve({ orgId, eventId, orderId }) }))
}

function sale(n: string, org: string, event: string) {
  const ticket = { id: `type-${n}`, name: "General", price_cents: 50000, currency: "ZAR", event_id: event }
  const order = { id: `order-${n}`, org_id: org, status: "paid", total_cents: 50000, currency: "ZAR", buyer_email: `${n}@fans.test` }
  const item = { id: `item-${n}`, order_id: order.id, ticket_code: `CODE-${n}`, status: "issued", ticket_types: ticket }
  s.tables.orders.push({ ...order, order_items: [{ ticket_types: ticket }] })
  s.tables.order_items.push({ ...item, orders: order })
  s.tables.payments.push({ id: `pay-${n}`, order_id: order.id, provider: "paystack", status: "succeeded", amount_cents: 50000, currency: "ZAR", ext_payment_id: `ref-${n}` })
}

describe("organiser order and payment access", () => {
  beforeEach(() => {
    s.paymentsRead.length = 0
    s.initiateRefund.mockReset().mockResolvedValue({ provider: "paystack", mode: "automatic" })
    vi.spyOn(console, "error").mockImplementation(() => {})
    s.tables = {
      org_members: [
        { user_id: "ann", org_id: "org-a", role: "organizer_admin" },
        { user_id: "fin", org_id: "org-a", role: "finance" },
        { user_id: "door", org_id: "org-a", role: "organizer_staff" },
        { user_id: "bob", org_id: "org-b", role: "organizer_owner" },
      ],
      events: [{ id: "a1", org_id: "org-a", title: "A one" }, { id: "a2", org_id: "org-a", title: "A two" }, { id: "b1", org_id: "org-b", title: "B one" }],
      event_staff: [], admin_users: [], orders: [], order_items: [], payments: [], refunds: [], ticket_types: [],
      order_adjustments: [], transfers: [], audit_log: [],
    }
    sale("a1", "org-a", "a1")
    sale("a2", "org-a", "a2")
    sale("b1", "org-b", "b1")
  })

  it.each(["ann", "fin"])("%s sees and refunds a payment for their own event", async (user) => {
    s.user = user
    const html = await open("org-a", "a1", "order-a1")
    expect(html).toContain("Payments (1)")
    expect(html).toContain("ref-a1")
    expect(html).toContain("Refund via Paystack")
    expect(await initiateRefundAction("org-a", "a1", "item-a1", 10000, "Agreed")).toMatchObject({ ok: true })
    expect(s.tables.refunds).toMatchObject([{ payment_id: "pay-a1", amount_cents: 10000, initiated_by: user }])
    expect(s.initiateRefund).toHaveBeenCalledTimes(1)
  })

  it.each(["ann", "fin"])("%s cannot see or refund another organiser's payment", async (user) => {
    s.user = user
    // The other organiser's own address, then their order and ticket under this organiser's event.
    await expect(open("org-b", "b1", "order-b1")).rejects.toThrow("redirect:")
    await expect(open("org-a", "a1", "order-b1")).rejects.toThrow("redirect:/403")
    for (const [org, event] of [["org-b", "b1"], ["org-a", "b1"], ["org-a", "a1"]]) {
      expect(await initiateRefundAction(org, event, "item-b1", 10000, "Agreed")).toMatchObject({ ok: false })
    }
    await expect(completeManualRefundAction("org-a", "a1", "order-b1", "refund", "ref", "note")).rejects.toThrow("Order not found")
    expect(s.paymentsRead).toEqual([])
    expect(s.tables.refunds).toEqual([])
    expect(s.initiateRefund).not.toHaveBeenCalled()
  })

  it("does not open an order under a different event of the same organiser", async () => {
    for (s.user of ["ann", "fin"]) await expect(open("org-a", "a1", "order-a2")).rejects.toThrow("redirect:/403")
    await expect(completeManualRefundAction("org-a", "a1", "order-a2", "refund", "ref", "note")).rejects.toThrow("Order not found")
    expect(s.paymentsRead).toEqual([])
  })

  it("keeps door staff out of orders and refunds", async () => {
    s.user = "door"
    await expect(open("org-a", "a1", "order-a1")).rejects.toThrow("redirect:")
    await expect(OrderDetailPage({ params: Promise.resolve({ orgId: "org-a", eventId: "a1", orderId: "order-a1" }) })).rejects.toThrow("redirect:")
    expect(await initiateRefundAction("org-a", "a1", "item-a1", 10000, "Agreed")).toMatchObject({ ok: false })
    expect(s.paymentsRead).toEqual([])
  })

  it("hides revoking from finance", async () => {
    s.user = "ann"
    expect(await open("org-a", "a1", "order-a1")).toContain(">Revoke<")
    s.user = "fin"
    expect(await open("org-a", "a1", "order-a1")).not.toContain(">Revoke<")
  })
})
