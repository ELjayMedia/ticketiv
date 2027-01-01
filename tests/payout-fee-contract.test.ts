import fs from "node:fs"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { payoutBreakdown } from "@/lib/payouts/payout-fee"
import { DEFAULT_SETTLEMENT_HOLD_DAYS, parsePayoutPosition, settlementRuleCopy } from "@/lib/payouts/payout-position"

// TICK-564 / TICK-556 and TICK-350 (Lethu, 27 Dec 2026): payouts on request
// with no wait after the show, and a flat E35 fee taken from each payout.
const migration = fs.readFileSync(
  path.join(process.cwd(), "supabase/migrations/20261227220000_tick564_tick350_payout_on_request_e35_fee.sql"),
  "utf8",
)

describe("no settlement wait by default (TICK-564)", () => {
  it("makes a show's money payable once the show has ended", () => {
    expect(DEFAULT_SETTLEMENT_HOLD_DAYS).toBe(0)
    expect(parsePayoutPosition({}).settlementHoldDays).toBe(0)
    expect(settlementRuleCopy(DEFAULT_SETTLEMENT_HOLD_DAYS)).toBe("Payable once each show has ended")
    expect(migration).toMatch(/payout_settlement_overrides o where o\.org_id = p_org\),\s*0\s*\);/)
  })
})

describe("E35 payout fee (TICK-350)", () => {
  it("keeps the fee in a versioned setting, seeded at E35, changed only by the admin writer", () => {
    expect(migration).toContain("create table if not exists public.payout_fee_settings")
    expect(migration).toContain("select 3500, 'SZL', true")
    expect(migration).toContain("revoke insert, update, delete, truncate on table public.payout_fee_settings from anon, authenticated;")
    expect(migration).toContain("grant execute on function public.admin_set_payout_fee(integer, uuid) to service_role;")
    expect(migration).toContain("revoke all on function public.admin_set_payout_fee(integer, uuid) from anon, authenticated;")
    expect(migration).toContain("'business_action', 'set_payout_fee'")
  })

  it("snapshots the fee on each payout and refuses an amount that isn't more than it", () => {
    expect(migration).toContain("add column if not exists payout_fee_cents integer not null default 0")
    expect(migration).toContain("net_amount_cents integer generated always as (amount_cents - payout_fee_cents) stored")
    expect(migration).toContain("v_fee := app.current_payout_fee_cents();")
    expect(migration).toMatch(/if p_amount_cents <= v_fee then\s+raise exception 'amount_below_payout_fee'/)
    expect(migration).toContain("values (p_org_id, p_amount_cents, v_fee, v_currency, v_provider, 'requested')")
    // The balance checks still come first, so a held balance still says why.
    expect(migration.indexOf("'insufficient_balance'")).toBeLessThan(migration.indexOf("'amount_below_payout_fee'"))
  })

  it("shows the organiser what they will receive before they confirm", () => {
    expect(payoutBreakdown(100_000, 3_500)).toEqual({ amountMinor: 100_000, feeMinor: 3_500, receiveMinor: 96_500 })
    expect(payoutBreakdown(3_000, 3_500).receiveMinor).toBe(0)
  })
})
