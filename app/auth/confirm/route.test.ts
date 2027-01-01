import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  getUser: vi.fn(),
  rpc: vi.fn(),
}))

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      verifyOtp: mocks.verifyOtp,
      exchangeCodeForSession: mocks.exchangeCodeForSession,
      getUser: mocks.getUser,
    },
    rpc: mocks.rpc,
  }),
}))

import { GET as confirm } from "@/app/auth/confirm/route"
import { GET as callback } from "@/app/auth/callback/route"

function location(response: Response) {
  const url = new URL(response.headers.get("location") ?? "", "https://ticketiv.app")
  return `${url.pathname}${url.search}`
}

describe("password recovery email links", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: "u1", email: "a@b.co", user_metadata: {} } }, error: null })
    mocks.rpc.mockResolvedValue({ error: null })
  })

  it("verifies a token_hash recovery link server-side and opens the reset page (any device)", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null })
    const response = await confirm(
      new NextRequest("https://ticketiv.app/auth/confirm?token_hash=abc&type=recovery&next=/reset-password"),
    )
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ token_hash: "abc", type: "recovery" })
    expect(location(response)).toBe("/reset-password")
  })

  it("accepts a PKCE code on /auth/confirm for links from the default email template", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null })
    const response = await confirm(new NextRequest("https://ticketiv.app/auth/confirm?code=xyz&next=/reset-password"))
    expect(mocks.exchangeCodeForSession).toHaveBeenCalledWith("xyz")
    expect(location(response)).toBe("/reset-password")
  })

  it("sends an invalid or expired recovery link back to forgot-password with a clear reason", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: { message: "Token has expired or is invalid" } })
    const response = await confirm(
      new NextRequest("https://ticketiv.app/auth/confirm?token_hash=old&type=recovery&next=/reset-password"),
    )
    expect(location(response)).toBe("/forgot-password?error=recovery_link_invalid")
  })

  it("no longer runs the per-login profile bootstrap (the sign-up trigger owns it)", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null })
    await confirm(new NextRequest("https://ticketiv.app/auth/confirm?token_hash=abc&type=signup&next=/"))
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null })
    await callback(new NextRequest("https://ticketiv.app/auth/callback?code=xyz&next=/"))
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.getUser).not.toHaveBeenCalled()
  })

  it("ignores off-site next values", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null })
    const response = await callback(new NextRequest("https://ticketiv.app/auth/callback?code=xyz&next=//evil.example/x"))
    expect(response.headers.get("location")).toBe("/")
  })

  it("keeps the login error for non-recovery confirmation failures", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: { message: "invalid" } })
    const response = await confirm(new NextRequest("https://ticketiv.app/auth/confirm?token_hash=x&type=signup&next=/"))
    expect(location(response)).toBe("/login?error=email_confirmation_failed")
  })

  it("routes a cross-browser PKCE failure on /auth/callback to forgot-password for recovery", async () => {
    mocks.exchangeCodeForSession.mockResolvedValue({ error: { message: "code verifier not found" } })
    const response = await callback(new NextRequest("https://ticketiv.app/auth/callback?code=xyz&next=/reset-password"))
    expect(location(response)).toBe("/forgot-password?error=recovery_link_invalid")
  })

  it("never redirects off-site through next", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null })
    const response = await confirm(
      new NextRequest("https://ticketiv.app/auth/confirm?token_hash=abc&type=recovery&next=//evil.example"),
    )
    expect(response.headers.get("location")).toBe("/")
  })

  it("never sends the browser to the container's bind address", async () => {
    mocks.verifyOtp.mockResolvedValue({ error: null })
    mocks.exchangeCodeForSession.mockResolvedValue({ error: null })
    const at = (path: string) => new NextRequest(`http://0.0.0.0:3000${path}`, { headers: { host: "ticketiv.app" } })
    const responses = [
      await callback(at("/auth/callback?code=xyz&next=/me")),
      await callback(at("/auth/callback")),
      await confirm(at("/auth/confirm?token_hash=abc&type=signup&next=/me")),
      await confirm(at("/auth/confirm")),
    ]
    expect(responses.map((r) => r.headers.get("location"))).toEqual([
      "/me",
      "/login?error=missing_auth_code",
      "/me",
      "/login?error=email_confirmation_failed",
    ])
  })

  it("tells an ELJAY ID fan to confirm their email instead of calling the link incomplete", async () => {
    const response = await callback(
      new NextRequest(
        "https://ticketiv.app/auth/callback?next=/&error=access_denied&error_code=provider_email_needs_verification",
      ),
    )
    expect(location(response)).toBe("/login?error=email_needs_confirmation")
  })
})
