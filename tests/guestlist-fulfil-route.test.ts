import { beforeEach, describe, expect, it, vi } from "vitest"

// TICK-576: fn_issue_guestlist reads a missing or zero quantity as "issue
// everything left", so the route must refuse bad input, not pass it on.
const s = vi.hoisted(() => ({
  entry: { id: "", event_id: "" } as { id: string; event_id: string } | null,
  rpc: vi.fn(),
}))

const EVENT = "11111111-1111-4111-8111-111111111111"
const OTHER_EVENT = "22222222-2222-4222-8222-222222222222"
const ENTRY = "33333333-3333-4333-8333-333333333333"

vi.mock("@/lib/supabase-server", () => ({
  createServerSupabaseClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "organiser" } } }) },
    rpc: s.rpc,
  }),
}))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const chain: any = { maybeSingle: async () => ({ data: s.entry, error: null }) }
    for (const method of ["select", "eq"]) chain[method] = () => chain
    return { from: () => chain }
  },
}))

import { POST } from "@/app/api/events/[eventId]/guestlist/[entryId]/fulfil/route"
import { parseFulfilQuantity } from "@/lib/guestlist/fulfil-request"

function call(body: unknown, eventId = EVENT, entryId = ENTRY, malformed = false) {
  const request = { json: async () => (malformed ? Promise.reject(new SyntaxError("bad json")) : body) } as any
  return POST(request, { params: Promise.resolve({ eventId, entryId }) })
}

describe("guestlist fulfil quantity", () => {
  beforeEach(() => {
    s.entry = { id: ENTRY, event_id: EVENT }
    s.rpc.mockReset().mockResolvedValue({ data: { order_id: "order", quantity: 2, fulfilled_count: 2, remaining_count: 3 }, error: null })
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  it("refuses malformed JSON, null, zero, negative, fractional and missing quantities without issuing", async () => {
    const bad: Array<[unknown, boolean]> = [
      [null, true],
      [null, false],
      [[3], false],
      [{}, false],
      [{ quantity: null }, false],
      [{ quantity: 0 }, false],
      [{ quantity: -2 }, false],
      [{ quantity: 1.5 }, false],
      [{ quantity: "2.5" }, false],
      [{ quantity: "lots" }, false],
      [{ quantity: 1e9 }, false],
    ]
    for (const [body, malformed] of bad) {
      const response = await call(body, EVENT, ENTRY, malformed)
      expect(response.status, JSON.stringify(body)).toBe(400)
    }
    expect(s.rpc).not.toHaveBeenCalled()
  })

  it("refuses an entry from another event, or a malformed id", async () => {
    expect((await call({ quantity: 2 }, OTHER_EVENT)).status).toBe(404)
    s.entry = null
    expect((await call({ quantity: 2 })).status).toBe(404)
    expect((await call({ quantity: 2 }, "not-a-uuid")).status).toBe(404)
    expect(s.rpc).not.toHaveBeenCalled()
  })

  it("issues exactly the quantity asked for", async () => {
    const response = await call({ quantity: 2 })
    expect(response.status).toBe(201)
    expect(s.rpc).toHaveBeenCalledWith("fn_issue_guestlist", { p_guestlist_entry_id: ENTRY, p_allocate: 2 })
    expect(parseFulfilQuantity({ quantity: "3" })).toEqual({ ok: true, quantity: 3 })
  })
})
