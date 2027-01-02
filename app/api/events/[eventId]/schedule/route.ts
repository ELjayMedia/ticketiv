import { eventTimeZone, parseEventLocalDateTime } from "@ticketiv/shared"
import { NextResponse, type NextRequest } from "next/server"

import { isEventManager } from "@/lib/events/manage-access"
import { scheduleSaveError } from "@/lib/events/schedule-save"
import { createAdminClient } from "@/lib/supabase/admin"
import { getAuthUser } from "@/lib/auth/session"

type RouteContext = { params: Promise<{ eventId: string }> }
type ScheduleDateInput = { starts_at?: string; ends_at?: string }

async function getUserId() {
  return (await getAuthUser())?.id ?? null
}

async function loadManageContext(admin: ReturnType<typeof createAdminClient>, eventId: string, userId: string, readOnly = false) {
  const { data: event, error } = await admin.from("events").select("id, org_id, starts_at, ends_at, tz").eq("id", eventId).maybeSingle()
  if (error) throw error
  if (!event) return { allowed: false, event: null }

  const { data: globalAdmin } = await admin.from("admin_users").select("role_tier").eq("user_id", userId).eq("active", true).maybeSingle()
  if (globalAdmin && (readOnly || globalAdmin.role_tier !== "read_only_admin")) return { allowed: true, event }

  return { allowed: await isEventManager(admin, event, userId), event }
}

/**
 * Dates arrive as typed in the wizard ("2026-11-16T19:00"): wall-clock time
 * where the event happens. Read them in the event's zone, never the server's.
 */
function normalizeDateRows(body: any, tz: string) {
  const sourceRows = Array.isArray(body.dates) && body.dates.length > 0 ? (body.dates as ScheduleDateInput[]) : [{ starts_at: body.starts_at, ends_at: body.ends_at }]

  const rows = sourceRows.map((item, index) => {
    const startsAt = typeof item.starts_at === "string" ? item.starts_at : ""
    const endsAt = typeof item.ends_at === "string" ? item.ends_at : ""
    const startDate = parseEventLocalDateTime(startsAt, tz) ?? new Date(Number.NaN)
    const endDate = parseEventLocalDateTime(endsAt, tz) ?? new Date(Number.NaN)

    if (!startsAt || Number.isNaN(startDate.getTime())) throw new Error(`Valid start date and time is required for date ${index + 1}`)
    if (!endsAt || Number.isNaN(endDate.getTime())) throw new Error(`Valid end date and time is required for date ${index + 1}`)
    if (endDate <= startDate) throw new Error(`End date must be after start date for date ${index + 1}`)

    return { starts_at: startDate.toISOString(), ends_at: endDate.toISOString() }
  })

  rows.sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())
  return rows
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const { eventId } = await context.params
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const admin = createAdminClient()
  const { allowed, event } = await loadManageContext(admin, eventId, userId, true)
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 })
  if (!allowed) return NextResponse.json({ error: "Permission denied" }, { status: 403 })

  const { data: dates, error } = await admin.from("event_dates").select("id, starts_at, ends_at").eq("event_id", eventId).order("starts_at", { ascending: true })

  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ event, dates: dates ?? [] })
}

export async function PUT(request: NextRequest, context: RouteContext) {
  const { eventId } = await context.params
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const admin = createAdminClient()
  const { allowed, event } = await loadManageContext(admin, eventId, userId)
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 })
  if (!allowed) return NextResponse.json({ error: "Permission denied" }, { status: 403 })

  const body = await request.json().catch(() => ({}))
  const tz = eventTimeZone(typeof body.tz === "string" ? body.tz : null)

  let rows: Array<{ starts_at: string; ends_at: string }>
  try {
    rows = normalizeDateRows(body, tz)
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || "Invalid schedule" }, { status: 400 })
  }

  // One transaction: sessions, the event's start and end, and the audit row
  // (TICK-574). Unchanged sessions keep their ids, and a session a
  // day-specific ticket type uses can't be moved or removed.
  const db = admin as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> }
  const { data: saved, error: saveError } = await db.rpc("fn_replace_event_schedule", {
    p_event_id: eventId,
    p_actor_id: userId,
    p_dates: rows,
    p_tz: tz,
    p_source: "schedule",
  })

  if (saveError) {
    const { status, message } = scheduleSaveError(saveError)
    if (status >= 500) console.error("[schedule] fn_replace_event_schedule failed", saveError)
    return NextResponse.json({ error: message }, { status })
  }

  const result = (saved ?? {}) as { event?: unknown; dates?: unknown[] }
  return NextResponse.json({ event: result.event ?? null, dates: result.dates ?? [] })
}
