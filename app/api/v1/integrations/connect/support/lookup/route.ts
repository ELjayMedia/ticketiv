import { NextResponse } from "next/server"

import { getOptionalServerEnvVar } from "@/lib/env"
import { lookupSupport } from "@/lib/integrations/support-lookup"
import {
  MAX_BODY_BYTES,
  parseSupportLookupInput,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifySupportLookupSignature,
} from "@/lib/integrations/support-lookup-core"

// TICK-543 — POST /api/v1/integrations/connect/support/lookup
// Called only by ELJAY Connect for the support panel in Chatwoot (AGENCY-147).
// Signed with CONNECT_SUPPORT_LOOKUP_SECRET; read-only; no session, no cookies.

export const dynamic = "force-dynamic"
const headers = { "Cache-Control": "no-store" }

export async function POST(request: Request) {
  const secret = getOptionalServerEnvVar("CONNECT_SUPPORT_LOOKUP_SECRET")
  if (!secret) return NextResponse.json({ error: "not_found" }, { status: 404, headers })

  const length = Number(request.headers.get("content-length") ?? "0")
  if (length > MAX_BODY_BYTES) return NextResponse.json({ error: "request_limit" }, { status: 413, headers })
  const body = await request.text()
  if (body.length > MAX_BODY_BYTES) return NextResponse.json({ error: "request_limit" }, { status: 413, headers })

  const signed = verifySupportLookupSignature(
    secret,
    request.headers.get(TIMESTAMP_HEADER),
    request.headers.get(SIGNATURE_HEADER),
    body,
  )
  if (!signed) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers })

  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400, headers })
  }
  const parsed = parseSupportLookupInput(raw)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400, headers })

  try {
    const result = await lookupSupport(parsed.input)
    // Audit line without personal data: which kind of lookup, how many results.
    console.info(
      "[support-lookup]",
      JSON.stringify({
        by: parsed.input.email ? "email" : parsed.input.phoneDigits ? "phone" : "reference",
        matched: result.matched,
        records: result.records.length,
      }),
    )
    return NextResponse.json(result, { headers })
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers })
  }
}
