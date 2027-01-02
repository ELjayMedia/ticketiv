import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { TICKET_TYPE_HAS_TICKETS_MESSAGE, ticketTypeSaveError } from "@/lib/tickets/ticket-type-save"

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8")

describe("TICK-575 ticket type writes", () => {
  it("keeps the licensed-capacity refusal and the issued-tickets message", () => {
    expect(ticketTypeSaveError({ code: "P0001", message: "licensed_capacity_exceeded", hint: "200" })).toMatchObject({ status: 409 })
    expect(ticketTypeSaveError({ code: "P0001", message: "licensed_capacity_exceeded", hint: "200" }).message).toContain("200")
    expect(ticketTypeSaveError({ code: "23503", message: "ticket_type_has_tickets" })).toEqual({ status: 409, message: TICKET_TYPE_HAS_TICKETS_MESSAGE })
  })

  it("separates bad input, missing rows and outages", () => {
    expect(ticketTypeSaveError({ code: "23514", message: "new row violates check constraint" }).status).toBe(400)
    expect(ticketTypeSaveError({ code: "22023", message: "ticket_type_field_not_allowed" }).status).toBe(400)
    expect(ticketTypeSaveError({ code: "P0002", message: "ticket_type_not_found" }).status).toBe(404)
    expect(ticketTypeSaveError({ code: "23503", message: "update or delete on table violates foreign key" }).status).toBe(409)
    const outage = ticketTypeSaveError({ code: "57014", message: "canceling statement due to statement timeout" })
    expect(outage.status).toBe(500)
    expect(outage.message).toContain("Nothing was changed")
  })

  it("writes the ticket type and its channel through one database function", () => {
    const create = source("app/api/events/[eventId]/tickets/route.ts")
    const update = source("app/api/events/[eventId]/tickets/[ticketTypeId]/route.ts")
    for (const [path, route] of [["create", create], ["update", update]] as const) {
      expect(route, path).toContain('rpc("fn_save_ticket_type"')
      expect(route, path).not.toContain('.from("ticket_type_channels").upsert(')
      expect(route, path).not.toContain('.from("audit_log").insert(')
    }
    expect(update).toContain('rpc("fn_delete_ticket_type"')
    expect(update).not.toContain('.from("ticket_type_channels").delete()')
    expect(update).not.toContain('.from("ticket_types").delete()')
  })

  it("is one transaction, for the server only", () => {
    const sql = source("supabase/migrations/20270102100000_tick575_ticket_type_writes.sql")
    expect(sql).toContain("security definer")
    expect(sql).toContain("set search_path to ''")
    expect(sql).toContain("raise exception 'ticket_type_has_tickets'")
    expect(sql).toContain("on conflict (ticket_type_id, channel) do update")
    for (const fn of ["fn_save_ticket_type", "fn_delete_ticket_type"]) {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated;`))
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`))
    }
  })
})
