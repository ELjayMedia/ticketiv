import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

const state = vi.hoisted(() => ({
  request: null as Record<string, unknown> | null,
  users: {} as Record<string, Record<string, unknown> | null>,
  rpcCalls: [] as Array<[string, unknown]>,
  deleteUser: vi.fn(async () => ({ error: null })),
  updateUserById: vi.fn(async () => ({ error: null })),
  signIn: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
}))

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.request }) }) }),
    }),
    rpc: async (name: string, args: unknown) => {
      state.rpcCalls.push([name, args])
      return { data: null, error: null }
    },
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: state.users[id] ?? null } }),
        deleteUser: state.deleteUser,
        updateUserById: state.updateUserById,
      },
    },
  }),
}))
vi.mock("@/lib/env-public", () => ({ getRequiredSupabasePublicConfig: () => ({ url: "http://x", anonKey: "k" }) }))
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { signInWithPassword: state.signIn, signOut: state.signOut } }),
}))

import { finishAccountMerge, verifyOtherAccount } from "@/lib/accounts/merge"
import { maskIdentifier, mergeDocumentPath } from "@/lib/accounts/merge-shared"

describe("merge helpers", () => {
  it("masks the other account's identifier", () => {
    expect(maskIdentifier({ kind: "email", email: "ada@example.com" })).toBe("a••@example.com")
    expect(maskIdentifier({ kind: "phone", phone: "+26876123456" })).toBe("•••• 3456")
  })
  it("builds document paths only for allowed types, inside the user's folder", () => {
    expect(mergeDocumentPath("u1", "b1", "id", "image/jpeg")).toBe("u1/b1/id.jpg")
    expect(mergeDocumentPath("u1", "b1", "selfie", "application/pdf")).toBe("u1/b1/selfie.pdf")
    expect(mergeDocumentPath("u1", "b1", "id", "text/html")).toBeNull()
  })
})

describe("verifyOtherAccount", () => {
  beforeEach(() => {
    state.signIn.mockReset()
    state.signOut.mockClear()
  })
  it("signs in by cellphone, returns the user and ends that session", async () => {
    state.signIn.mockResolvedValue({ data: { user: { id: "src" }, session: {} }, error: null })
    const res = await verifyOtherAccount("7612 3456", "pw")
    expect(state.signIn).toHaveBeenCalledWith({ phone: expect.stringMatching(/^\+268/), password: "pw" })
    expect(res).toEqual({ ok: true, userId: "src", masked: expect.stringContaining("••••") })
    expect(state.signOut).toHaveBeenCalled()
  })
  it("rejects a wrong password without saying which part was wrong", async () => {
    state.signIn.mockResolvedValue({ data: { user: null, session: null }, error: { message: "Invalid login credentials" } })
    expect(await verifyOtherAccount("ada@example.com", "nope")).toEqual({ ok: false, reason: "wrong_credentials" })
  })
  it("rejects something that is neither an email nor a number", async () => {
    expect(await verifyOtherAccount("hello", "pw")).toEqual({ ok: false, reason: "invalid_identifier" })
    expect(state.signIn).not.toHaveBeenCalled()
  })
})

describe("finishAccountMerge", () => {
  beforeEach(() => {
    state.rpcCalls = []
    state.deleteUser.mockClear()
    state.updateUserById.mockClear()
    state.request = { id: "r1", status: "approved", requester_id: "keep", source_user_id: "src", moved_email: null, moved_phone: null }
    state.users = {
      keep: { id: "keep", email: "ada@example.com", email_confirmed_at: "t", phone: "" },
      src: { id: "src", email: null, phone: "26876123456", phone_confirmed_at: "t" },
    }
  })

  it("records the cellphone, closes the old account, gives the phone to the kept one, marks it merged", async () => {
    const res = await finishAccountMerge("r1")
    expect(res.ok).toBe(true)
    expect(state.rpcCalls[0]).toEqual(["fn_record_account_merge_identifiers", { p_request_id: "r1", p_email: null, p_phone: "+26876123456" }])
    expect(state.deleteUser).toHaveBeenCalledWith("src", true)
    expect(state.updateUserById).toHaveBeenCalledWith("keep", { phone: "+26876123456", phone_confirm: true })
    expect(state.rpcCalls.at(-1)?.[0]).toBe("fn_mark_account_merge_finished")
  })

  it("on a retry after the old account was closed, uses the recorded identifiers", async () => {
    state.request = { ...state.request!, moved_phone: "+26876123456" }
    state.users.src = { id: "src", phone: "", deleted_at: "t" }
    const res = await finishAccountMerge("r1")
    expect(res.ok).toBe(true)
    expect(state.deleteUser).not.toHaveBeenCalled()
    expect(state.rpcCalls.map((c) => c[0])).toEqual(["fn_mark_account_merge_finished"])
    expect(state.updateUserById).toHaveBeenCalledWith("keep", { phone: "+26876123456", phone_confirm: true })
  })

  it("does nothing for a request that isn't approved", async () => {
    state.request = { ...state.request!, status: "pending" }
    expect((await finishAccountMerge("r1")).ok).toBe(false)
    expect(state.deleteUser).not.toHaveBeenCalled()
  })

  it("stops before changing sign-in if the old account can't be closed", async () => {
    state.deleteUser.mockResolvedValueOnce({ error: { message: "boom" } } as never)
    const res = await finishAccountMerge("r1")
    expect(res.ok).toBe(false)
    expect(state.updateUserById).not.toHaveBeenCalled()
  })
})
