import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import { resolveSupabasePublicKey } from "@/lib/env-public"
import { authCookieOptions } from "@/lib/organizer/host"
import {
  isExpectedSignedOutAuthError,
  isStaleSupabaseRefreshTokenError,
  isSupabaseAuthTokenCookie,
} from "@/lib/supabase/auth-errors"

const DEVICE_AUTHENTICATED_SCANNER_APIS = new Set([
  "/api/scanner/manifest",
  "/api/scanner/scans",
  "/api/scanner/session",
  "/api/scanner/sync",
  "/api/scanner/validate",
])

function redirectToLogin(request: NextRequest, from: string) {
  const url = request.nextUrl.clone()
  if (from === "/super-admin" || from.startsWith("/super-admin/")) {
    url.pathname = "/super-admin/login"
    url.search = ""
  } else {
    url.pathname = "/login"
    url.searchParams.set("from", from)
  }
  return NextResponse.redirect(url)
}

function clearSupabaseAuthTokenCookies(request: NextRequest, response: NextResponse) {
  for (const { name } of request.cookies.getAll()) {
    if (isSupabaseAuthTokenCookie(name)) {
      const shared = authCookieOptions()
      // A cookie set on the shared domain (.ticketiv.app) only clears with that domain.
      if (shared) response.cookies.set(name, "", { ...shared, path: "/", maxAge: 0 })
      else response.cookies.delete(name)
    }
  }
}

function recoverSignedOutSession(request: NextRequest, path: string, error: unknown) {
  const redirect = redirectToLogin(request, path)
  if (isStaleSupabaseRefreshTokenError(error)) {
    clearSupabaseAuthTokenCookies(request, redirect)
  }
  return redirect
}

/**
 * Refreshes the Supabase session and enforces auth gates.
 *
 * Public routes (no auth needed):
 *   /, /browse, /events/[id], /artists, /categories, /category/*, /organisers,
 *   /host, /marketplace, /privacy, /terms, /refund-policy, /data-deletion,
 *   /support, /help, /sign-in, /login, /verify, /signup, /organizer/register,
 *   /forgot-password, /reset-password, /verify-email, /auth/*, /403, /maintenance
 *
 * Public APIs with their own verification:
 *   /api/discover/*, /api/search/suggest, /api/mobile/tickets/*, /api/mobile/organizer/*,
 *   /api/orders/preview/*, /t/*, /o/* (signed ticket / order token),
 *   selected /api/scanner/* device endpoints,
 *   /api/payouts, /api/payments/paystack/webhook, /api/payments/momo/callback,
 *   /api/payments/eljay (signed by EljayPayments, TICK-572),
 *   /api/payments/deltapay/* (checkout return/callback, signed wallet callback),
 *   /api/integrations/payments/<provider>/webhook,
 *   /api/v1/integrations/n8n/daily-totals (signed by n8n),
 *   /api/v1/integrations/connect/support/lookup (signed by ELJAY Connect),
 *   /api/v1/integrations/eljaytunes/artists/<id>/shows (public shows only)
 *
 * Onboarding gate:
 *   /onboarding — requires session, allowed without a handle
 *
 * Protected (auth required, optionally + handle):
 *   /orgs/*, /app/*, /admin/*,
 *   /profile, /payments, /checkout/*, /orders/*, /tickets/*
 *
 * Safety:
 *   Public routes are returned before any Supabase call. This prevents a slow or
 *   unavailable auth service from taking down the public marketplace with a
 *   request timeout.
 *
 *   If env vars are missing or any DB call throws on protected routes, we pass
 *   through rather than 500 so the rest of the app remains accessible. Auth
 *   errors are logged.
 */
/** /api/integrations/payments/<provider>/webhook, one path segment for the provider. */
const PAYMENT_WEBHOOK_PATH = /^\/api\/integrations\/payments\/[a-z0-9_-]+\/webhook$/

/** /api/v1/integrations/eljaytunes/artists/<id>/shows, one path segment for the artist. */
const ELJAYTUNES_SHOWS_PATH = /^\/api\/v1\/integrations\/eljaytunes\/artists\/[^/]+\/shows$/

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request })
  const path = request.nextUrl.pathname

  // Allow static assets, Next internals, the sign-out API, unauthenticated
  // health endpoints, and endpoints that perform their own authentication.
  // Scanner device APIs must reach their route handlers even after the browser
  // user signs out: those handlers verify the provisioned device session.
  if (
    path.startsWith("/_next") ||
    path.startsWith("/favicon") ||
    path.startsWith("/api/sign-out") ||
    DEVICE_AUTHENTICATED_SCANNER_APIS.has(path) ||
    path === "/api/health" ||
    path.startsWith("/api/health/") ||
    path.startsWith("/api/cron/") ||
    // Supabase Auth's Send SMS hook: signed by Supabase, verified in the route.
    path === "/api/auth/send-sms-hook" ||
    path.startsWith("/api/discover/") ||
    path === "/api/search/suggest" ||
    path.startsWith("/api/mobile/tickets/") ||
    // Order link preview card: gated by the signed order token in the path.
    // Meta fetches it (no session) as the WhatsApp ticket template header.
    path.startsWith("/api/orders/preview/") ||
    // Delivered ticket links (WhatsApp, SMS, email) and their preview images:
    // the signed token in the path is the capability, so a buyer opening the
    // link in a chat's in-app browser, a friend it was forwarded to, and the
    // chat app's link-preview crawler all need to get through without a session.
    path.startsWith("/t/") ||
    path.startsWith("/o/") ||
    // "Stop these messages" links: the signed token is the capability.
    path.startsWith("/stop/") ||
    // Ticketiv Organizer app: bearer-token auth, verified in the route handlers.
    path.startsWith("/api/mobile/organizer/") ||
    path === "/api/payouts" ||
    path === "/api/payments/paystack/webhook" ||
    path === "/api/payments/momo/callback" ||
    // EljayPayments: HMAC-signed message, verified and read back in the route.
    path === "/api/payments/eljay" ||
    // DeltaPay: hosted-checkout return/callback and the signed wallet callback.
    // Each route verifies with DeltaPay server-side (or by signature); a guest
    // returning from checkout and DeltaPay's servers carry no Ticketiv session.
    path.startsWith("/api/payments/deltapay/") ||
    // Unified payment webhooks: each provider adapter verifies its own request.
    PAYMENT_WEBHOOK_PATH.test(path) ||
    // n8n back office nightly totals: HMAC-signed by n8n, verified in the route.
    path === "/api/v1/integrations/n8n/daily-totals" ||
    // Support panel lookup: HMAC-signed by ELJAY Connect, verified in the route.
    path === "/api/v1/integrations/connect/support/lookup" ||
    // EljayTunes reads an artist's published shows: anonymous read under RLS.
    ELJAYTUNES_SHOWS_PATH.test(path) ||
    // Browser CSP violation reports arrive from signed-out visitors too.
    path === "/api/csp-report" ||
    path.includes(".")
  ) {
    return response
  }

  const publicPrefixes = [
    "/sign-in",
    "/login",
    "/signup",
    "/organizer/register",
    "/verify",
    "/forgot-password",
    "/reset-password",
    "/verify-email",
    "/auth/",
    "/403",
    "/maintenance",
    "/browse",
    "/artists",
    "/categories",
    "/category/",
    "/organisers",
    "/venues",
    "/search",
    "/series",
    "/host",
    "/marketplace",
    "/privacy",
    "/terms",
    "/refund-policy",
    "/data-deletion",
    "/support",
    "/help",
  ]
  const isPublicBrowsing =
    path === "/super-admin/login" || publicPrefixes.some((p) => path.startsWith(p))
  const isRootOrEvent =
    path === "/" ||
    path.startsWith("/events")

  // Public browsing routes must never wait on Supabase auth. The page/API code
  // can still load public data, but the middleware should not block rendering.
  if (isPublicBrowsing || isRootOrEvent) {
    return response
  }

  // Scanner shells can be opened by dedicated devices provisioned with setup
  // codes. The scanner API routes enforce either a user session or an active
  // device_session before returning event/scanning data.
  if (path === "/scan" || path.startsWith("/scan/")) {
    return response
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseKey = resolveSupabasePublicKey(
    supabaseUrl,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  )

  // No Supabase configured → let everything through. Pages will handle their own
  // unauthenticated states. This avoids a 500 wall when env is missing.
  if (!supabaseUrl || !supabaseKey) {
    return response
  }

  try {
    const supabase = createServerClient(supabaseUrl, supabaseKey, {
      cookieOptions: authCookieOptions(),
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value)
          }
          response = NextResponse.next({ request })
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options)
          }
        },
      },
    })

    // IMPORTANT: do not run code between createServerClient() and getClaims().
    // getClaims() refreshes an expired session (writing the new cookies) and
    // verifies the access token's signature locally against the project's
    // published signing keys, so a navigation no longer waits on a Supabase
    // Auth round trip (getUser). Pages that need the full, revocation-checked
    // user still call getUser() (once per request: lib/auth/session.ts).
    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims()

    if (claimsError) {
      if (isExpectedSignedOutAuthError(claimsError)) {
        return recoverSignedOutSession(request, path, claimsError)
      }
      throw claimsError
    }

    const userId = typeof claimsData?.claims?.sub === "string" ? claimsData.claims.sub : null

    // Authed user landing on onboarding should be moved forward only after auth.
    async function hasHandle(): Promise<boolean> {
      if (!userId) return false
      try {
        const { data } = await supabase
          .from("user_handles")
          .select("handle")
          .eq("user_id", userId)
          .maybeSingle()
        return !!data
      } catch {
        return false
      }
    }

    // Onboarding routes require a session. Only the base handle picker should
    // move a user who already has a handle back home; role onboarding pages
    // (/onboarding/organizer, /onboarding/talent) remain valid for established
    // attendee accounts that are adding another context.
    if (path.startsWith("/onboarding")) {
      if (!userId) {
        return redirectToLogin(request, path)
      }
      if (path === "/onboarding" && (await hasHandle())) {
        return NextResponse.redirect(new URL("/", request.url))
      }
      return response
    }

    // All other routes require auth
    if (!userId) {
      return redirectToLogin(request, path)
    }

    // Handle gate for app/profile/payment/order/ticket routes. Buyer-owned
    // order and ticket pages are exempt: guest (anonymous) buyers never have a
    // handle, and paying (MoMo approval), confirming, refunding or opening a
    // ticket must not detour through onboarding. RLS still scopes the reads to
    // the buyer. Resale and transfer stay gated — they are account features.
    const requiresHandle = ["/app/", "/profile", "/payments", "/checkout/", "/orders/", "/tickets/"]
    const isBuyerOwnedPage =
      /^\/orders\/[^/]+(\/(confirmation|momo|refund))?$/.test(path) ||
      /^\/tickets\/[^/]+$/.test(path)
    if (!isBuyerOwnedPage && requiresHandle.some((p) => path.startsWith(p))) {
      if (!(await hasHandle())) {
        return NextResponse.redirect(new URL("/onboarding", request.url))
      }
    }

    // Admin routes
    if (path.startsWith("/admin")) {
      try {
        const { data: adminRow } = await supabase
          .from("admin_users")
          .select("user_id")
          .eq("user_id", userId)
          .maybeSingle()
        if (!adminRow) {
          return NextResponse.redirect(new URL("/403", request.url))
        }
      } catch {
        return NextResponse.redirect(new URL("/403", request.url))
      }
      return response
    }

    // Org routes: /orgs/:orgId/* only need a signed-in user here. Who may
    // enter is decided by the org layout (getOrganizerAccess): org members,
    // platform admins, and people assigned to one of the org's events — the
    // last are invisible to this RLS-scoped client (event_staff is hidden from
    // authenticated reads), so a membership check here would turn away door
    // staff. Data stays protected by RLS either way.
    if (/^\/orgs\/[^/]+/.test(path)) {
      return response
    }

    return response
  } catch (err) {
    if (isExpectedSignedOutAuthError(err)) {
      return recoverSignedOutSession(request, path, err)
    }

    // Any unexpected failure: pass through rather than 500 the entire app.
    console.error("[middleware] error:", err)
    return response
  }
}
