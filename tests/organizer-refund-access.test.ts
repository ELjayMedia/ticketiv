import { beforeEach, describe, expect, it, vi } from "vitest"

// An organiser's session cannot read payments or refunds (RLS: buyer only), so
// every refund from the order screen failed with "No successful payment found".
const s = vi.hoisted(() => ({
  role: "organizer_admin" as string | null,
  orgOfOrder: "org",
  inserts: [] as Array<{ client: string; table: string; row: any }>,
  reads: [] as string[],
  initiateRefund: vi.fn(),
}))

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/payments/refunds", () => ({ initiateRefund: s.initiateRefund }))

function client(name: "session" | "server") {
  // The finance role's session can't read orders or tickets either (TICK-577).
  const hidden =
    name === "session"
      ? new Set(["payments", "refunds", ...(s.role === "finance" ? ["orders", "order_items"] : [])])
      : new Set<string>()
  const rows: Record<string, () => any> = {
    org_members: () => (s.role ? { role: s.role } : null),
    events: () => ({ id: "event" }),
    order_items: () => ({ id: "item", order_id: "order", status: "issued", ticket_types: { event_id: "event", price_cents: 50000 } }),
    orders: () => ({ id: "order", org_id: "org", currency: "ZAR", total_cents: 50000 }),
    payments: () => ({ id: "payment", provider: "paystack", amount_cents: 50000, currency: "ZAR" }),
    refunds: () => ({ id: "refund", payment_id: "payment", status: "requested", payments: { order_id: "order", orders: { id: "order", org_id: s.orgOfOrder, order_items: [{ ticket_types: { event_id: "event" } }] } } }),
  }
  return {
    auth: { getUser: async () => ({ data: { user: { id: "organiser" } } }) },
    from(table: string) {
      s.reads.push(`${name}:${table}`)
      const one = async () => ({ data: hidden.has(table) ? null : rows[table]?.() ?? null, error: null })
      const chain: any = { maybeSingle: one, single: one, then: (done: any) => done({ data: [], error: null }) }
      for (const method of ["select", "eq", "in", "order", "limit"]) chain[method] = () => chain
      chain.insert = (row: any) => {
        s.inserts.push({ client: name, table, row })
        return chain
      }
      return chain
    },
  }
}
vi.mock("@/lib/supabase-server", () => ({ createServerSupabaseClient: () => client("session") }))
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => client("server") }))

import { approveRefundAction, initiateRefundAction, revokeTicketAction } from "@/app/orgs/[orgId]/events/[eventId]/orders/actions"

describe("organiser refund access", () => {
  beforeEach(() => {
    s.role = "organizer_admin"
    s.orgOfOrder = "org"
    s.inserts.length = 0
    s.reads.length = 0
    s.initiateRefund.mockReset().mockResolvedValue({ provider: "paystack", mode: "automatic" })
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  it("starts a partial refund for an organiser admin", async () => {
    expect(await initiateRefundAction("org", "event", "item", 10000, "Agreed")).toMatchObject({ ok: true, refundId: "refund" })
    const refund = s.inserts.find((i) => i.table === "refunds")
    expect(refund).toMatchObject({ client: "server", row: { amount_cents: 10000, type: "partial", initiated_by: "organiser" } })
    expect(s.initiateRefund).toHaveBeenCalledWith("refund")
  })

  it("touches no payment for someone without a refund role", async () => {
    for (const role of [null, "scanner", "organizer_staff"]) {
      s.role = role
      expect(await initiateRefundAction("org", "event", "item", 10000, "Agreed")).toMatchObject({ ok: false })
      expect(await approveRefundAction("org", "event", "refund")).toMatchObject({ ok: false })
    }
    expect(s.reads.some((r) => r.startsWith("server:"))).toBe(false)
    expect(s.initiateRefund).not.toHaveBeenCalled()
  })

  it("refuses to approve another organisation's refund", async () => {
    s.orgOfOrder = "someone-else"
    expect(await approveRefundAction("org", "event", "refund")).toEqual({ ok: false, error: "Refund does not belong to this event" })
    expect(s.initiateRefund).not.toHaveBeenCalled()
  })

  it("returns the reason a refund was refused, so the screen can show it", async () => {
    expect(await initiateRefundAction("org", "event", "item", 60000, "Agreed")).toEqual({
      ok: false, error: "Refund exceeds the remaining refundable amount of ZAR 500.00",
    })
  })

  it("lets the finance role refund, though its session can't read the order (TICK-577)", async () => {
    s.role = "finance"
    expect(await initiateRefundAction("org", "event", "item", 10000, "Agreed")).toMatchObject({ ok: true, refundId: "refund" })
    expect(s.reads).toContain("server:order_items")
    expect(s.reads).toContain("server:orders")
    expect(s.initiateRefund).toHaveBeenCalledWith("refund")
  })

  it("does not let the finance role revoke a ticket", async () => {
    s.role = "finance"
    await expect(revokeTicketAction("org", "event", "item")).rejects.toThrow("Forbidden")
  })
})
