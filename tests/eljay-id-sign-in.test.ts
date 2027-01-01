import fs from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  signInWithOAuth: vi.fn(),
  assertFeatureEnabled: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`)
  }),
  origin: "https://ticketiv.app" as string | null,
}))

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signInWithOAuth: mocks.signInWithOAuth } }) }))
vi.mock("@/lib/feature-flags", () => ({ assertFeatureEnabled: mocks.assertFeatureEnabled }))
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }))
vi.mock("next/headers", () => ({ headers: async () => new Headers(mocks.origin ? { origin: mocks.origin } : {}) }))

import { eljayIdSignInAction } from "@/app/(auth)/eljay-id-actions"
import { ELJAY_ID_FLAG, eljayIdRedirectTo } from "@/lib/auth/eljay-id"

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8")

function form(values: Record<string, string>) {
  const data = new FormData()
  for (const [k, v] of Object.entries(values)) data.set(k, v)
  return data
}

describe("ELJAY ID sign-in (EID-33)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.origin = "https://ticketiv.app"
    mocks.assertFeatureEnabled.mockResolvedValue(undefined)
    mocks.signInWithOAuth.mockResolvedValue({ data: { url: "https://id.eljaymedia.com/realms/eljay-customers/auth" }, error: null })
  })

  it("returns through the PKCE callback with a same-site next", () => {
    expect(eljayIdRedirectTo("https://ticketiv.app", "/tickets")).toBe("https://ticketiv.app/auth/callback?next=%2Ftickets")
    expect(eljayIdRedirectTo("https://ticketiv.app", null)).toBe("https://ticketiv.app/auth/callback")
  })

  it("starts Supabase's Keycloak provider and sends the browser to ELJAY ID", async () => {
    await expect(eljayIdSignInAction(form({ next: "/orgs/1" }))).rejects.toThrow("REDIRECT:https://id.eljaymedia.com/")
    expect(mocks.assertFeatureEnabled).toHaveBeenCalledWith("eljay_id_login_enabled")
    expect(mocks.signInWithOAuth).toHaveBeenCalledWith({
      provider: "keycloak",
      options: { redirectTo: "https://ticketiv.app/auth/callback?next=%2Forgs%2F1", scopes: "openid email profile phone" },
    })
  })

  it("drops an off-site next", async () => {
    await expect(eljayIdSignInAction(form({ next: "//evil.example" }))).rejects.toThrow("REDIRECT:")
    expect(mocks.signInWithOAuth.mock.calls[0][0].options.redirectTo).toBe("https://ticketiv.app/auth/callback")
  })

  it("does nothing while the flag is off", async () => {
    mocks.assertFeatureEnabled.mockRejectedValue(new Error("This feature is not available."))
    await expect(eljayIdSignInAction(form({}))).rejects.toThrow("This feature is not available.")
    expect(mocks.signInWithOAuth).not.toHaveBeenCalled()
  })

  it("goes back to login with a plain message when ELJAY ID can't start", async () => {
    mocks.signInWithOAuth.mockResolvedValue({ data: { url: null }, error: { message: "provider disabled" } })
    await expect(eljayIdSignInAction(form({}))).rejects.toThrow("REDIRECT:/login?error=eljay_id_unavailable")
  })

  it("lets existing Ticketiv accounts log in with their password while ELJAY ID is on", () => {
    expect(read("app/(auth)/login/page.tsx")).toMatch(/<EljayIdSignIn mode="login"[^\n]*\n\s*<ExistingAccountLogin/)
    expect(read("components/auth/existing-account-login.tsx")).toContain("<LoginForm")
  })

  it("keeps the old forms as the backup and seeds the flag off", () => {
    for (const page of ["app/(auth)/login/page.tsx", "app/(auth)/signup/page.tsx"]) {
      const src = read(page)
      expect(src).toContain('isFeatureEnabled("eljay_id_login_enabled")')
      expect(src).toMatch(/eljayId \? \(\s*(<>\s*)?<EljayIdSignIn/)
    }
    const migration = read("supabase/migrations/20261229130000_eid33_eljay_id_login_flag.sql")
    expect(migration).toContain(`'${ELJAY_ID_FLAG}', false`)
  })
})
