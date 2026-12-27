import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { migrationFunction, migrationFunctionGrants, migrationTableGrants } from "./helpers/migration-contract"

// TICK-540 contracts. Behaviour is proven end to end by the SQL harnesses
// supabase/tests/tick539_540_fees_holds.sql and tick540_owner_answers.sql
// (which also covers 20261223100000, settlement from the end of the show); these pin the shape that the
// harness relies on so a later migration cannot quietly undo it.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8")

/** The chain joins every definition; ordering checks need the one that is live. */
const latest = (name: string) => {
  const chain = migrationFunction(name)
  const starts = [...chain.matchAll(/create (or replace )?function /g)].map((m) => m.index ?? 0)
  return chain.slice(starts.at(-1) ?? 0)
}

const hold = latest("app.event_payout_hold")
const summary = latest("public.fn_org_finance_summary_unchecked")
const payout = migrationFunction("public.fn_request_payout_unchecked")
const funding = latest("public.fn_refund_funding_check")
const override = migrationFunction("public.admin_set_payout_hold_override")
const tier = migrationFunction("public.admin_upsert_promoter_tier")
const settlementOverride = migrationFunction("public.admin_set_settlement_wait_override")
const bulk = migrationFunction("public.admin_prepare_event_bulk_refunds")
const owed = migrationFunction("app.promoter_owed")
const position = latest("app.org_payout_position")
const holdsByEvent = latest("app.org_payout_holds")
const payableAt = latest("app.event_payable_at")
const payoutLatest = latest("public.fn_request_payout_unchecked")
const answers = read("supabase/migrations/20261222120000_tick540_owner_answers.sql")

const OWNER_RPCS = [
  "public.admin_upsert_promoter_tier",
  "public.admin_set_payout_hold_override",
  "public.admin_mark_event_no_show",
  "public.fn_refund_funding_check",
  "public.admin_resolve_payout_shortfall",
  "public.admin_promoter_payout_profile",
  "public.admin_set_settlement_wait_override",
  "public.admin_prepare_event_bulk_refunds",
  "public.admin_payout_settlement_overview",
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
    for (const table of [
      "promoter_tiers",
      "payout_hold_overrides",
      "payout_hold_change_log",
      "payout_shortfalls",
      "payout_settlement_overrides",
      "promoter_fee_debts",
    ]) {
      const grants = migrationTableGrants(`public.${table}`)
      expect(grants.anon ?? [], table).toEqual([])
      expect(grants.authenticated ?? [], table).toEqual([])
      expect(grants.service_role ?? [], table).toEqual(["select"])
    }
  })

  it("lets owner overrides win over the first-timer rule, which still beats the earned tier (owner answer 3)", () => {
    const firstTime = hold.indexOf("v_tier.first_time")
    expect(firstTime).toBeGreaterThan(0)
    expect(hold.indexOf("'event_override'")).toBeLessThan(firstTime)
    expect(hold.indexOf("'promoter_override'")).toBeLessThan(firstTime)
    expect(hold.indexOf("'tier_override'")).toBeLessThan(firstTime)
    expect(hold.indexOf("'tier'::text")).toBeGreaterThan(firstTime)
    expect(hold).toMatch(/v_tier\.first_time then\s+return query select 10000, 'first_time'/)
  })

  it("seeds the owner's tiers: 100% new, 60% after 3 shows, 30% after 10, owner-edited tiers untouched (answer 1)", () => {
    expect(answers).toContain("('new',         'New promoter', 0, 10000,  0, true)")
    expect(answers).toContain("('established', 'Middle tier',  2,  6000,  3, true)")
    expect(answers).toContain("('trusted',     'Top tier',     3,  3000, 10, true)")
    expect(answers).toContain("v_row.updated_by is not null then")
  })

  it("lets only the owner change one organiser's settlement wait, logged with old, new and reason (answer 4)", () => {
    expect(settlementOverride).toContain("app.is_owner_admin(p_actor_id)")
    expect(settlementOverride).toContain("'settlement_override'")
    expect(settlementOverride).toContain("insert into public.audit_log")
    expect(position).toContain("v_days integer := app.org_settlement_hold_days(p_org)")
    // TICK-564 / TICK-556 (27 Dec 2026): no wait by default; the override still applies.
    expect(latest("app.org_settlement_hold_days")).toMatch(/,\s*0\s*\);/)
  })

  it("prepares bulk refunds for cancelled events only, at face value, sending nothing itself (answer 5)", () => {
    expect(bulk).toContain("app.is_owner_admin(p_actor_id)")
    expect(bulk).toContain("v_event.cancelled_at is null then")
    expect(bulk).toContain("'source', 'bulk_cancelled_event'")
    expect(bulk).toContain("order_price_cents")
    expect(bulk).not.toContain("fn_refund_funding_check")
    expect(bulk).not.toMatch(/status\s*=\s*'processing'/)
  })

  it("records the fee gap as owed by the promoter and reports it in the summary (answer 6)", () => {
    expect(funding).toContain("insert into public.promoter_fee_debts")
    expect(funding).toContain("v_needed := v_refund.amount_cents - v_fee_gap")
    expect(owed).toContain("r.status = 'processed'")
    expect(summary).toContain("'owed_to_ticketiv_cents'")
    expect(summary).toContain("'fee_gap_owed_cents'")
  })

  it("keeps cancelled events fully held and releases once the show has taken place", () => {
    expect(hold).toMatch(/cancelled_at is not null then\s+return query select 10000, 'cancelled'/)
    expect(hold).toMatch(/v_end <= now\(\) then\s+return query select 0, 'event_ended'/)
    // Nothing configured → 100%.
    expect(hold).toContain("return query select 10000, 'default'::text, v_end")
  })

  it("takes held money out of the payable balance and refuses payouts of it", () => {
    expect(summary).toContain("v_position := app.org_payout_position(p_org_id)")
    expect(summary).toContain("'available_cents', (v_position->>'available_cents')::bigint")
    expect(summary).toContain("'payout_hold_cents', (v_position->>'held_until_event_cents')::bigint")
    expect(position).toContain("greatest(v_captured - v_before - v_wait - v_orphan, 0)")
    expect(payout).toContain("'funds_held_until_event'")
    expect(payout).toContain("pg_advisory_xact_lock")
  })

  it("makes an event's money payable only once the settlement wait after the show has passed (23 Dec)", () => {
    // The wait runs from the end of the show, per organiser (no wait by default since TICK-564).
    expect(payableAt).toContain("app.event_end_at(e.id) + make_interval(days => app.org_settlement_hold_days(e.org_id))")
    // Not before the show, whatever the tier: held 100% until payable.
    expect(holdsByEvent).toContain("when c.ends_at > now() then 'before_show'")
    expect(holdsByEvent).toContain("when c.payable_at > now() then 'settlement_wait'")
    expect(holdsByEvent).toContain("case when s.source = 'payable' then 0::bigint else greatest(s.net_cents, 0) end")
    expect(holdsByEvent).not.toContain("event_payout_hold")
    // Cancelled events never become payable: the refund path keeps the money.
    expect(holdsByEvent).toContain("when c.cancelled_at is not null then 'cancelled'")
    // The payout request refuses with the reason that matches the rule.
    expect(payoutLatest).toMatch(/v_available \+ v_pending_settlement then\s+raise exception 'funds_pending_settlement'/)
    expect(payoutLatest).toContain("pg_advisory_xact_lock")
    // The super-admin queue reads the same position.
    expect(latest("public.admin_payout_settlement_overview")).toContain("app.org_payout_position(o.id)")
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
    expect(funding).toContain("v_ok := v_shortfall <= 0 or v_release")
    expect(funding).toContain("'ok', v_ok")
  })
})

describe("TICK-540 payout holds (app)", () => {
  const dispatcher = read("lib/payments/refunds.ts")
  const organizerActions = read("app/orgs/[orgId]/events/[eventId]/orders/actions.ts")
  const consoleActions = read("app/super-admin/console-actions.ts")
  const holdActions = read("app/super-admin/payout-holds/actions.ts")
  const holdPage = read("app/super-admin/payout-holds/page.tsx")
  const bulkDispatch = read("lib/payouts/bulk-refund.ts")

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
    expect(actions.length).toBe(7)
    for (const name of actions) {
      const body = holdActions.slice(holdActions.indexOf(`export async function ${name}(`)).split("\nexport async function ")[0]
      expect(body, name).toContain('requireAdminRole(["super_admin"])')
      expect(body, name).toContain("p_actor_id: user.id")
    }
  })

  it("sends bulk refunds only through the single dispatcher, never releasing a shortfall", () => {
    expect(holdActions).toContain('rpc("admin_prepare_event_bulk_refunds"')
    expect(bulkDispatch).toContain("initiate: (refundId: string) => Promise<unknown> = initiateRefund")
    expect(bulkDispatch).not.toContain("ownerReleaseBy")
    expect(bulkDispatch).toContain("isRefundFundingShortfallError(error)")
  })

  it("shows money owed to Ticketiv to the organiser", () => {
    const finance = read("app/orgs/[orgId]/finance/page.tsx")
    expect(finance).toContain('label="Owed to Ticketiv"')
    expect(finance).toContain("s.fee_gap_owed_cents")
    const queue = read("app/super-admin/payouts/page.tsx")
    expect(queue).toContain('rpc("admin_payout_settlement_overview"')
    expect(queue).not.toContain("ledger_entries")
    expect(read("app/super-admin/payout-holds/page.tsx")).toContain("parsePayoutPosition(profile.position)")
  })
})
