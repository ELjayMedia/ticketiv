import type { NextRequest } from "next/server"

import { safeNext } from "@/lib/auth/redirect"
import { relativeRedirect } from "@/lib/auth/relative-redirect"

/** Where an auth email link should continue to (`next` or `redirectTo`), same-site only. */
export function linkNext(request: NextRequest): string {
  const params = request.nextUrl.searchParams
  return safeNext(params.get("next")) ?? safeNext(params.get("redirectTo")) ?? "/"
}

export function redirectWithError(destination: { pathname: string; error: string }) {
  return relativeRedirect(`${destination.pathname}?${new URLSearchParams({ error: destination.error })}`)
}
