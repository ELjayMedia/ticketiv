import { NextResponse } from "next/server"

import { getOptionalServerEnvVar } from "@/lib/env"
import { readDailyTotals } from "@/lib/integrations/n8n-backoffice"
import {
  isCalendarDay,
  PLATFORM,
  PLATFORM_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyBackofficeSignature,
} from "@/lib/integrations/n8n-backoffice-core"

// TICK-544 — GET /api/v1/integrations/n8n/daily-totals?date=YYYY-MM-DD
// Called only by the n8n back office (AGENCY-152) once a night. Signed with
// N8N_BACKOFFICE_SECRET over "<timestamp>.date=<date>"; read-only; no fan data.

export const dynamic = "force-dynamic"
const headers = { "Cache-Control": "no-store" }

export async function GET(request: Request) {
  const secret = getOptionalServerEnvVar("N8N_BACKOFFICE_SECRET")
  if (!secret) return NextResponse.json({ error: "not_found" }, { status: 404, headers })

  const date = new URL(request.url).searchParams.get("date")
  const signed =
    request.headers.get(PLATFORM_HEADER) === PLATFORM &&
    verifyBackofficeSignature(
      secret,
      request.headers.get(TIMESTAMP_HEADER),
      request.headers.get(SIGNATURE_HEADER),
      `date=${date ?? ""}`,
    )
  if (!signed) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers })
  if (!isCalendarDay(date)) return NextResponse.json({ error: "invalid_date" }, { status: 422, headers })

  try {
    const totals = await readDailyTotals(date)
    console.info("[n8n-daily-totals]", JSON.stringify({ date, rails: totals.rails.length, sms: totals.sms_sent }))
    return NextResponse.json(totals, { headers })
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers })
  }
}
