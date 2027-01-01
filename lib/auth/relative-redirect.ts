import { NextResponse } from "next/server"

const BASE = "https://relative.invalid"

/**
 * Redirect to a path on the site the browser is already on. In the self-hosted
 * container `request.url` holds the bind address (http://0.0.0.0:3000), so a
 * redirect built from it sends the browser to a dead page. A relative Location
 * can't. Anything that isn't a same-site path goes to the home page.
 */
export function relativeRedirect(path: string, status: 303 | 307 = 307): NextResponse {
  return new NextResponse(null, { status, headers: { Location: sameSitePath(path) } })
}

function sameSitePath(path: string): string {
  let url: URL
  try {
    url = new URL(path, BASE)
  } catch {
    return "/"
  }
  // A pathname can itself start with "//" (from "/.//host"), which a browser reads as another site.
  if (url.origin !== BASE || url.pathname.startsWith("//")) return "/"
  return `${url.pathname}${url.search}${url.hash}`
}
