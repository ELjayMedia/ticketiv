import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { migrationFunction, migrationFunctionGrants, migrationTableGrants } from "./helpers/migration-contract"

// TICK-540 contracts. Behaviour is proven end to end by the SQL harness
// supabase/tests/tick539_540_fees_holds.sql; these pin the shape that the
// harness relies on so a later migration cannot quietly undo it.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8")

const hold = migrationFunction("app.event_payout_hold")
const summary = migrationFunction("public.fn_org_finance_summary_unchecked")
const payout = migrationFunction("public.fn_request_payout_unchecked")
const funding = migrationFunction("public.fn_refund_funding_check")
const override = migrationFunction("public.admin_set_payout_hold_override")
const tier = migrationFunction("public.admin_upsert_promoter_tier")

const OWNER_RPCS = [
  "public.admin_upsert_promoter_tier",
  "public.admin_set_payout_hold_override",
  "public.admin_mark_event_no_show",
  "public.fn_refund_funding_check",
  "public.admin_resolve_payout_shortfall",
  "public.admin_promoter_payout_profile",
]

describe("TICK-540 payout holds (database)", () => {
  it("keeps every hold RPC service-role only", () => {
    for (const name of OWNER_RPCS) {
      const grants = migrationFunctionGrants(name)
      expect(grants.publicExecute, name).toBe(false)
      expect(grants.grantees, name).toEqual(["service_role"])
    }
  })

  it("keeps the hold tables out of the browser and writable only through RPCs", () => {
    for (const table of ["promoter_tiers", "payout_hold_overrides", "payout_hold_change_log", "payout_shortfalls"]) {
      const grants = migrationTableGrants(`public.${table}`)
      expect(grants.anon ?? [], table).toEqual([])
      expect(grants.authenticated ?? [], table).toEqual([])
      expect(grants.service_role ?? [], table).toEqual(["select"])
    }
  })

  it("holds first-time promoters fully, before any override", () => {
    const firstTime = hold.indexOf("v_tier.first_time")
    expect(firstTime).toBeGreaterThan(0)
    expect(hold.indexOf("'event_override'")).toBeGreaterThan(firstTime)
    expect(hold.indexOf("'promoter_override'")).toBeGreaterThan(firstTime)
    expect(hold).toMatch(/v_tier\.first_time then\s+return query select 10000, 'first_time'/)
  })

  it("keeps cancelled events fully held and releases once the show has taken place", () => {
    expect(hold).toMatch(/cancelled_at is not null then\s+return query select 10000, 'cancelled'/)
    expect(hold).toMatch(/v_end <= now\(\) then\s+return query select 0, 'event_ended'/)
    // Nothing configured → 100%.
    expect(hold).toContain("return query select 10000, 'default'::text, v_end")
  })

  it("takes held money out of the payable balance and refuses payouts of it", () => {
    expect(summary).toContain("from app.org_payout_holds(p_org_id) h")
    expect(summary).toContain("least(v_settled_net::bigint, v_net::bigint - v_held)")
    expect(summary).toContain("'payout_hold_cents', v_held")
    expect(payout).toContain("'funds_held_until_event'")
    expect(payout).toContain("pg_advisory_xact_lock")
  })

  it("only lets the owner override, and logs old and new values", () => {
    for (const body of [override, tier]) {
      expect(body).toContain("app.is_owner_admin(p_actor_id)")
      expect(body).toContain("insert into public.payout_hold_change_log")
      expect(body).toContain("insert into public.audit_log")
    }
    expect(override).toMatch(/old_value, new_value/)
    expect(read("supabase/migrations/20261222100000_tick539_540_min_fee_payout_holds.sql")).toContain(
      "before update or delete on public.payout_hold_change_log",
    )
  })

  it("refunds face value only, from promoter funds, and flags shortfalls instead of using Ticketiv's balance", () => {
    expect(funding).toContain("refund_exceeds_face_value")
    expect(funding).toContain("order_price_cents")
    expect(funding).toContain("insert into public.payout_shortfalls")
    // Released only by an explicit owner decision.
    expect(funding).toContain("v_release := p_owner_release_by is not null and app.is_owner_admin(p_owner_release_by)")
    expect(funding).toContain("'ok', v_shortfall <= 0 or v_release")
  })
})

describe("TICK-540 payout holds (app)", () => {
  const dispatcher = read("lib/payments/refunds.ts")
  const organizerActions = read("app/orgs/[orgId]/events/[eventId]/orders/actions.ts")
  const consoleActions = read("app/super-admin/console-actions.ts")
  const holdActions = read("app/super-admin/payout-holds/actions.ts")
  const holdPage = read("app/super-admin/payout-holds/page.tsx")

  it("checks funding in the single refund dispatcher before anything is sent", () => {
    expect(dispatcher).toContain('rpc("fn_refund_funding_check"')
    const check = dispatcher.indexOf("funding = await checkRefundFunding(")
    expect(check).toBeGreaterThan(0)
    expect(dispatcher.indexOf("await adapter.initiate(refundId)")).toBeGreaterThan(check)
    expect(dispatcher.indexOf("await claimManualRefund(context)")).toBeGreaterThan(check)
    expect(dispatcher).toContain("throw new RefundFundingShortfallError(funding)")
  })

  it("never releases a shortfall from organiser paths; only the owner console can", () => {
    expect(organizerActions).not.toContain("ownerReleaseBy")
    expect(organizerActions).toContain("refund_held_for_shortfall")
    expect(consoleActions).toContain('field(formData, "releaseShortfall") === "1"')
    expect(consoleActions).toContain("ownerReleaseBy: releaseShortfall ? g.context.user.id : null")
  })

  it("gates the payout-holds screen and every action to the owner", () => {
    expect(holdPage).toContain('requireAdminRole(["super_admin"])')
    const actions = [...holdActions.matchAll(/export async function (\w+)\(/g)].map((m) => m[1])
    expect(actions.length).toBe(5)
    for (const name of actions) {
      const body = holdActions.slice(holdActions.indexOf(`export async function ${name}(`)).split("\nexport async function ")[0]
      expect(body, name).toContain('requireAdminRole(["super_admin"])')
      expect(body, name).toContain("p_actor_id: user.id")
    }
  })
})
