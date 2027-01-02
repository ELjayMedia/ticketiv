import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { scheduleSaveError } from "@/lib/events/schedule-save"

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8")

describe("TICK-574 event schedule save", () => {
  it("explains a session that a day ticket uses", () => {
    const result = scheduleSaveError({ code: "23503", message: "admission_date_in_use" })
    expect(result.status).toBe(409)
    expect(result.message).toContain("day-specific ticket type")
    expect(result.message).toContain("Nothing was saved")
  })

  it("treats bad times as the caller's input", () => {
    expect(scheduleSaveError({ code: "22023", message: "schedule_date_range_invalid" }).status).toBe(400)
    expect(scheduleSaveError({ code: "22023", message: "schedule_dates_required" }).status).toBe(400)
    expect(scheduleSaveError({ code: "22007", message: 'invalid input syntax for type timestamp with time zone: "x"' }).status).toBe(400)
  })

  it("keeps the duplicate-event refusal and reports other failures as a server error", () => {
    expect(scheduleSaveError({ message: "duplicate_event: matches" }).status).toBe(409)
    expect(scheduleSaveError({ code: "P0002", message: "event_not_found" }).status).toBe(404)
    const outage = scheduleSaveError({ code: "57014", message: "canceling statement due to statement timeout" })
    expect(outage.status).toBe(500)
    expect(outage.message).toContain("Nothing was changed")
  })

  it("saves through one database function in both schedule endpoints", () => {
    for (const path of ["app/api/events/[eventId]/schedule/route.ts", "app/api/events/[eventId]/dates/route.ts"]) {
      const route = source(path)
      expect(route, path).toContain('rpc("fn_replace_event_schedule"')
      expect(route, path).not.toContain('.from("event_dates").delete()')
      expect(route, path).not.toContain('.from("event_dates")\n    .insert(')
      expect(route, path).not.toContain('.from("audit_log").insert(')
    }
  })

  it("keeps sessions that day tickets use, in one transaction, for the server only", () => {
    const sql = source("supabase/migrations/20270102090000_tick574_replace_event_schedule.sql")
    expect(sql).toContain("security definer")
    expect(sql).toContain("set search_path to ''")
    expect(sql).toContain("raise exception 'admission_date_in_use'")
    expect(sql).toContain("select min(s), max(e)")
    expect(sql).toContain("insert into public.audit_log")
    expect(sql).toMatch(/revoke all on function public\.fn_replace_event_schedule\([^)]*\) from public, anon, authenticated;/)
    expect(sql).toMatch(/grant execute on function public\.fn_replace_event_schedule\([^)]*\) to service_role;/)
  })
})
