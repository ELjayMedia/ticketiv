"use server"

import { headers } from "next/headers"
import { redirect } from "next/navigation"

import { ELJAY_ID_PROVIDER, ELJAY_ID_SCOPES, eljayIdRedirectTo } from "@/lib/auth/eljay-id"
import { safeNext } from "@/lib/auth/redirect"
import { assertFeatureEnabled } from "@/lib/feature-flags"
import { getTicketivPublicOrigin } from "@/lib/public-url"
import { createClient } from "@/lib/supabase/server"

/**
 * Start "Continue with ELJAY ID". The PKCE verifier is stored in this
 * browser's cookies and /auth/callback exchanges the code on return.
 */
export async function eljayIdSignInAction(formData: FormData): Promise<void> {
  await assertFeatureEnabled("eljay_id_login_enabled")

  const hdrs = await headers()
  const nextValue = formData.get("next")
  const next = safeNext(typeof nextValue === "string" ? nextValue : null)
  const origin = hdrs.get("origin")
  // Supabase only accepts redirect URLs on its allowlist, so a forged Origin can't redirect elsewhere.
  const base = origin && /^https?:\/\/[^/]+$/.test(origin) ? origin : getTicketivPublicOrigin()

  const supabase = await createClient()
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: ELJAY_ID_PROVIDER,
    options: { redirectTo: eljayIdRedirectTo(base, next), scopes: ELJAY_ID_SCOPES },
  })
  if (error || !data?.url) {
    console.error("[eljay-id] sign-in start failed", error?.message)
    redirect("/login?error=eljay_id_unavailable")
  }
  redirect(data.url)
}
