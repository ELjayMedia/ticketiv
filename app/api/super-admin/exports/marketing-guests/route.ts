import { NextResponse } from "next/server"

import { createAdminClient } from "@/lib/supabase/admin"
import { requireAdminRole } from "@/lib/super-admin/auth"
import { csvResponse, rowsToCsv } from "@/lib/super-admin/csv"

export const dynamic = "force-dynamic"

/**
 * GET /api/super-admin/exports/marketing-guests — guest buyers (no account
 * yet) who ticked "send me news" at checkout and haven't withdrawn or opted
 * out, one row per contact, with the wording they agreed to. Personal data:
 * super_admin only, and every download is written to the audit log.
 */
const COLUMNS = ["email", "phone", "consented_at", "source", "consent_text"]

export async function GET() {
  let actorId: string
  try {
    const { user } = await requireAdminRole(["super_admin"])
    actorId = user.id
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const admin = createAdminClient()
  const { data, error } = await (admin.rpc as any)("fn_admin_marketing_guest_contacts")
  if (error) return NextResponse.json({ error: "Export failed" }, { status: 500 })
  const rows = (data ?? []) as Record<string, unknown>[]

  await admin.from("audit_log").insert({
    org_id: null,
    actor_id: actorId,
    table_name: "marketing_consents",
    record_id: null,
    action: "other",
    changes: { business_action: "marketing_guest_export", row_count: rows.length },
  })

  return csvResponse(`ticketiv-marketing-guests-${new Date().toISOString().slice(0, 10)}.csv`, rowsToCsv(rows, COLUMNS))
}
