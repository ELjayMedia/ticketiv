/**
 * ELJAY ID: EljayMedia's shared sign-in for Ticketiv, EljayTunes and
 * NewsOnAfrica (EID-33). Supabase brokers it through its built-in Keycloak
 * provider, so the session, profile trigger and RLS stay exactly as they are.
 *
 * Behind the platform flag `eljay_id_login_enabled`. While it is off (the
 * default, and whenever the flag table can't be read) the login and sign-up
 * pages show Ticketiv's own forms, which stay in place as the backup.
 */

export const ELJAY_ID_FLAG = "eljay_id_login_enabled" as const

/** Supabase's provider id for Keycloak; the realm and client are set in Supabase Auth. */
export const ELJAY_ID_PROVIDER = "keycloak" as const

/** openid is required by Keycloak; phone lets cellphone-only fans arrive with their number. */
export const ELJAY_ID_SCOPES = "openid email profile phone"

/** Where ELJAY ID returns to: the existing PKCE callback, carrying a same-site `next`. */
export function eljayIdRedirectTo(origin: string, next: string | null | undefined): string {
  const url = new URL("/auth/callback", origin)
  if (next) url.searchParams.set("next", next)
  return url.toString()
}
