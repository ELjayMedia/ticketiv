import { NextResponse, type NextRequest } from "next/server"

import { notifyEventChanged } from "@/lib/notifications"
import { isEventManager } from "@/lib/events/manage-access"
import { scheduleSaveError, type ScheduleRow } from "@/lib/events/schedule-save"
import { createAdminClient } from "@/lib/supabase/admin"
import { getAuthUser } from "@/lib/auth/session"

type RouteContext = { params: Promise<{ eventId: string }> }

async function getUserId() {
  return (await getAuthUser())?.id ?? null
}

async function loadManageContext(admin: ReturnType<typeof createAdminClient>, eventId: string, userId: string, readOnly = false) {
  const { data: event, error } = await admin.from("events").select("id, org_id, title").eq("id", eventId).maybeSingle()
  if (error) throw error
  if (!event) return { allowed: false, event: null }

  const { data: globalAdmin } = await admin.from("admin_users").select("role_tier").eq("user_id", userId).eq("active", true).maybeSingle()
  if (globalAdmin && (readOnly || globalAdmin.role_tier !== "read_only_admin")) return { allowed: true, event }

  return { allowed: await isEventManager(admin, event, userId), event }
}

export async function GET(_request: NextRequest, context: RouteContext) {
  const { eventId } = await context.params
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const admin = createAdminClient()
  const { allowed, event } = await loadManageContext(admin, eventId, userId, true)
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 })
  if (!allowed) return NextResponse.json({ error: "Permission denied" }, { status: 403 })

  const { data, error } = await admin.from("event_dates").select("id, starts_at, ends_at").eq("event_id", eventId).order("starts_at", { ascending: true })
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  return NextResponse.json({ dates: data ?? [] })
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
  const dates = Array.isArray(body?.dates) ? body.dates : []
  const normalized: ScheduleRow[] = dates
    .map((item: any) => ({
      starts_at: typeof item?.starts_at === "string" ? item.starts_at : "",
      ends_at: typeof item?.ends_at === "string" ? item.ends_at : "",
    }))
    .filter((item: ScheduleRow) => item.starts_at && item.ends_at)

  if (normalized.length === 0) return NextResponse.json({ error: "At least one event date is required" }, { status: 400 })
  // Check every row before anything is written; the database checks again.
  for (const [index, item] of normalized.entries()) {
    const start = Date.parse(item.starts_at)
    const end = Date.parse(item.ends_at)
    if (Number.isNaN(start) || Number.isNaN(end)) return NextResponse.json({ error: `Valid start and end are required for date ${index + 1}` }, { status: 400 })
    if (end <= start) return NextResponse.json({ error: `End date must be after start date for date ${index + 1}` }, { status: 400 })
  }

  // Same single transaction as the schedule step (TICK-574): sessions, the
  // event's start and its latest end, and the audit row, or nothing at all.
  const db = admin as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> }
  const { data: saved, error } = await db.rpc("fn_replace_event_schedule", {
    p_event_id: eventId,
    p_actor_id: userId,
    p_dates: normalized,
    p_tz: null,
    p_source: "dates",
  })

  if (error) {
    const { status, message } = scheduleSaveError(error)
    if (status >= 500) console.error("[dates] fn_replace_event_schedule failed", error)
    return NextResponse.json({ error: message }, { status })
  }

  await notifyEventChanged({ orgId: event.org_id, eventId, title: event.title, changeType: "schedule_updated", actorId: userId, changes: { count: normalized.length } })

  return NextResponse.json({ dates: ((saved ?? {}) as { dates?: unknown[] }).dates ?? [] })
}
