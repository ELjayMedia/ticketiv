import Link from "next/link"
import { DEFAULT_EVENT_TIME_ZONE } from "@ticketiv/shared"

import { Button } from "@/components/quiet/ui/button"
import { Card, CardBody, CardDivider } from "@/components/quiet/ui/card"
import { Chip } from "@/components/quiet/ui/chip"
import { formatHoldBps, payoutHoldSourceLabel } from "@/lib/payouts/hold-policy"
import { parsePayoutPosition, settlementRuleCopy } from "@/lib/payouts/payout-position"
import { createAdminClient } from "@/lib/supabase/admin"
import { requireAdminRole } from "@/lib/super-admin/auth"
import {
  bulkRefundCancelledEventAction,
  markNoShowAction,
  resolveShortfallAction,
  saveTierAction,
  setEventOverrideAction,
  setPromoterOverrideAction,
  setSettlementWaitAction,
} from "./actions"

export const dynamic = "force-dynamic"
export const metadata = { title: "Payout holds · Super admin" }

type Tier = {
  id: string
  key: string
  name: string
  rank: number
  pre_event_hold_bps: number
  min_completed_events: number
  min_lifetime_net_cents: number
  active: boolean
}

type Shortfall = {
  id: string
  org_id: string
  event_id: string | null
  order_id: string | null
  refund_id: string
  refund_amount_cents: number
  covered_cents: number
  shortfall_cents: number
  currency: string
  status: string
  detected_at: string
  resolution_note: string | null
}

type LogRow = {
  id: string
  kind: string
  org_id: string | null
  event_id: string | null
  actor_id: string
  changed_at: string
  old_value: Record<string, unknown> | null
  new_value: Record<string, unknown> | null
  reason: string | null
}

type Hold = {
  event_id: string
  event_title: string
  event_net_cents: number
  hold_bps: number
  source: string
  releases_at: string | null
  held_cents: number
}

type Profile = {
  tier: {
    tier_id: string | null
    tier_key: string | null
    tier_name: string | null
    tier_hold_bps: number | null
    tier_source: string
    completed_events: number
    lifetime_net_cents: number
    first_time: boolean
    override_hold_bps: number | null
  } | null
  override: { tier_id: string | null; hold_bps: number | null; reason: string; set_at: string } | null
  event_overrides: Array<{ event_id: string; hold_bps: number; reason: string; set_at: string }>
  holds: Hold[]
  position: unknown
  settlement_hold_days: number
  settlement_override: { settlement_hold_days: number; reason: string; set_at: string } | null
  owed: { owed_cents: number; fee_gap_owed_cents: number; fee_gap_total_cents: number } | null
  fee_debts: Array<{
    id: string
    event_id: string | null
    order_id: string | null
    amount_cents: number
    currency: string
    created_at: string
    refund_status: string
  }>
}

const STATUS_COPY: Record<string, string> = {
  tier_saved: "Tier saved. Holds recalculate straight away.",
  override_saved: "Promoter override saved and logged.",
  override_cleared: "Promoter override cleared and logged.",
  event_override_saved: "Event override saved and logged.",
  event_override_cleared: "Event override cleared and logged.",
  no_show_marked: "Event marked as a no-show. Its money stays fully held; refund fans at face value.",
  shortfall_updated: "Shortfall updated.",
  settlement_saved: "Settlement wait changed for this promoter and logged.",
  settlement_cleared: "Settlement wait back to the 4-day default; logged.",
  bulk_refund_done: "Bulk refund run finished.",
}

function money(cents: number | null | undefined, currency = "SZL") {
  return `${currency} ${((cents ?? 0) / 100).toLocaleString("en-SZ", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function when(value: string | null | undefined) {
  if (!value) return "—"
  return new Intl.DateTimeFormat("en-SZ", { timeZone: DEFAULT_EVENT_TIME_ZONE, dateStyle: "medium", timeStyle: "short" }).format(
    new Date(value),
  )
}

function shortId(value: string | null | undefined) {
  return value ? `${value.slice(0, 8)}…` : "—"
}

function describeValue(value: Record<string, unknown> | null, tierNames: Map<string, string>) {
  if (!value) return "none"
  const parts: string[] = []
  if (typeof value.tier_id === "string") parts.push(`tier ${tierNames.get(value.tier_id) ?? shortId(value.tier_id)}`)
  if (typeof value.hold_bps === "number") parts.push(`hold ${formatHoldBps(value.hold_bps)}`)
  if (typeof value.pre_event_hold_bps === "number") parts.push(`hold ${formatHoldBps(value.pre_event_hold_bps)}`)
  if (typeof value.min_completed_events === "number") parts.push(`${value.min_completed_events}+ shows`)
  if (value.no_show === true) parts.push("no-show")
  return parts.length ? parts.join(", ") : "set"
}

const inputClass =
  "w-full rounded-[var(--radius)] border border-line-2 bg-surface px-3 py-2 font-mono text-[13px] text-ink focus:border-accent focus:outline-none"
const labelClass = "flex flex-col gap-1 text-[11px] font-semibold text-ink"

/**
 * `/super-admin/payout-holds` — TICK-540. Owner-only controls for how much of
 * a promoter's ticket money is held until each show has taken place, the
 * promoter tiers that lower it, overrides (always logged), no-show marking,
 * and refund shortfalls waiting for follow-up.
 */
export default async function PayoutHoldsPage({
  searchParams,
}: {
  searchParams?: Promise<{ org?: string; status?: string; bulk?: string; skipped?: string }>
}) {
  await requireAdminRole(["super_admin"])
  const params = searchParams ? await searchParams : {}
  const orgId = params.org && /^[0-9a-f-]{36}$/i.test(params.org) ? params.org : null
  const admin = createAdminClient() as any

  const [tiersRes, shortfallsRes, logRes, orgsRes] = await Promise.all([
    admin.from("promoter_tiers").select("*").order("rank"),
    admin.from("payout_shortfalls").select("*").in("status", ["open", "owner_released"]).order("detected_at", { ascending: false }).limit(100),
    admin.from("payout_hold_change_log").select("*").order("changed_at", { ascending: false }).limit(50),
    admin.from("organizations").select("id, name").order("name").limit(500),
  ])
  for (const res of [tiersRes, shortfallsRes, logRes, orgsRes]) if (res.error) throw new Error(res.error.message)

  const tiers = (tiersRes.data ?? []) as Tier[]
  const shortfalls = (shortfallsRes.data ?? []) as Shortfall[]
  const log = (logRes.data ?? []) as LogRow[]
  const orgs = (orgsRes.data ?? []) as Array<{ id: string; name: string }>
  const orgNames = new Map(orgs.map((o) => [o.id, o.name]))
  const tierNames = new Map(tiers.map((t) => [t.id, t.name]))

  let profile: Profile | null = null
  let orgEvents: Array<{ id: string; title: string; starts_at: string | null; cancelled_at: string | null }> = []
  if (orgId) {
    const [profileRes, eventsRes] = await Promise.all([
      admin.rpc("admin_promoter_payout_profile", { p_org_id: orgId }),
      admin.from("events").select("id, title, starts_at, cancelled_at").eq("org_id", orgId).order("starts_at", { ascending: false }).limit(100),
    ])
    if (profileRes.error) throw new Error(profileRes.error.message)
    if (eventsRes.error) throw new Error(eventsRes.error.message)
    profile = profileRes.data as Profile
    orgEvents = eventsRes.data ?? []
  }
  const eventTitles = new Map(orgEvents.map((e) => [e.id, e.title]))
  const position = profile ? parsePayoutPosition(profile.position) : null
  const openShortfallCents = shortfalls.filter((s) => s.status === "open").reduce((sum, s) => sum + s.shortfall_cents, 0)

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-2">
        <div className="font-mono text-[10px] uppercase tracking-wider text-ink-3">MONEY / PAYOUT HOLDS</div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-h1">Payout holds</h1>
          <Chip size="sm" variant="muted">Owner only</Chip>
        </div>
        <p className="max-w-3xl text-[13px] leading-5 text-ink-3">
          Ticket money is held until each event has taken place. First-time promoters are always held 100%. Promoters move
          up tiers as they complete shows, and higher tiers can be held less. Cancelled and no-show events stay fully held:
          fans get the face value back from the promoter&apos;s held funds, and the Ticketiv fee is kept. Anything the
          promoter&apos;s funds can&apos;t cover is listed below and never taken from Ticketiv&apos;s balance automatically.
        </p>
      </div>

      {params.status && STATUS_COPY[params.status] ? (
        <Card className="border-accent/30">
          <CardBody className="p-4">
            <p className="text-[13px] font-semibold text-ink">{STATUS_COPY[params.status]}</p>
            {params.status === "bulk_refund_done" && params.bulk ? (
              <p className="mt-1 text-[12px] text-ink-2">
                {params.bulk}
                {Number(params.skipped ?? 0) > 0 ? ` · ${params.skipped} skipped (refund already in progress or nothing left to refund)` : ""}
              </p>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      {/* ── Shortfalls ─────────────────────────────────────────────── */}
      <Card>
        <CardBody className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <p className="text-h3">Refund shortfalls</p>
              <p className="mt-1 text-[12px] text-ink-3">
                Refunds the promoter&apos;s held funds did not cover. Open ones were not sent.
              </p>
            </div>
            <p className="font-mono text-[18px] font-semibold tabular-nums text-ink">{money(openShortfallCents)} open</p>
          </div>
        </CardBody>
        <CardDivider />
        <div className="divide-y divide-line">
          {shortfalls.map((s) => (
            <div key={s.id} className="grid gap-3 px-5 py-4 lg:grid-cols-[1fr_auto] lg:items-start">
              <div className="flex flex-col gap-1 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[14px] font-semibold tabular-nums text-ink">{money(s.shortfall_cents, s.currency)} short</span>
                  <Chip size="sm" variant={s.status === "open" ? "accent" : "muted"}>
                    {s.status === "open" ? "Refund not sent" : "Owner released, recover from promoter"}
                  </Chip>
                </div>
                <span className="text-ink-2">
                  {orgNames.get(s.org_id) ?? shortId(s.org_id)} · refund {money(s.refund_amount_cents, s.currency)}, covered{" "}
                  {money(s.covered_cents, s.currency)} · {when(s.detected_at)}
                </span>
                <span className="flex flex-wrap gap-3">
                  {s.order_id ? (
                    <Link className="font-semibold text-accent hover:underline" href={`/super-admin/order/${s.order_id}#refunds`}>
                      Open order
                    </Link>
                  ) : null}
                  <Link className="font-semibold text-accent hover:underline" href={`/super-admin/payout-holds?org=${s.org_id}`}>
                    Promoter holds
                  </Link>
                </span>
                {s.resolution_note ? <span className="whitespace-pre-line text-ink-3">{s.resolution_note}</span> : null}
              </div>
              <form action={resolveShortfallAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="shortfall_id" value={s.id} />
                {orgId ? <input type="hidden" name="org" value={orgId} /> : null}
                <label className={labelClass}>
                  Outcome
                  <select name="status" className={inputClass} defaultValue="recovered">
                    <option value="recovered">Recovered from promoter</option>
                    <option value="written_off">Written off by Ticketiv</option>
                    <option value="cancelled">Refund cancelled</option>
                  </select>
                </label>
                <label className={labelClass}>
                  Note
                  <input name="note" required minLength={3} className={inputClass} placeholder="What happened" />
                </label>
                <Button type="submit" size="sm" variant="outline">Update</Button>
              </form>
            </div>
          ))}
          {!shortfalls.length ? <div className="px-5 py-6 text-center text-[13px] text-ink-3">No open shortfalls.</div> : null}
        </div>
      </Card>

      {/* ── Promoter ───────────────────────────────────────────────── */}
      <Card>
        <CardBody className="flex flex-col gap-4 p-5">
          <div>
            <p className="text-h3">Promoter</p>
            <p className="mt-1 text-[12px] text-ink-3">Their tier, track record, overrides and what is held per event.</p>
          </div>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <label className={`${labelClass} min-w-64`}>
              Promoter
              <select name="org" defaultValue={orgId ?? ""} className={inputClass}>
                <option value="">Choose a promoter…</option>
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}</option>
                ))}
              </select>
            </label>
            <Button type="submit" size="sm" variant="outline">Show</Button>
          </form>

          {orgId && profile ? (
            <div className="flex flex-col gap-5">
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Tier</p>
                  <p className="text-[14px] font-semibold text-ink">{profile.tier?.tier_name ?? "None"}</p>
                  <p className="text-[11px] text-ink-3">
                    {profile.tier?.tier_source === "owner_override" ? "Set by the owner" : "From track record"}
                  </p>
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Shows completed</p>
                  <p className="font-mono text-[14px] font-semibold tabular-nums text-ink">{profile.tier?.completed_events ?? 0}</p>
                  {profile.tier?.first_time ? <p className="text-[11px] text-warning">First-time: always 100% held</p> : null}
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Lifetime net</p>
                  <p className="font-mono text-[14px] font-semibold tabular-nums text-ink">{money(profile.tier?.lifetime_net_cents)}</p>
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Payable now</p>
                  <p className="font-mono text-[14px] font-semibold tabular-nums text-ink">{money(position?.availableCents)}</p>
                  <p className="text-[11px] text-ink-3">{settlementRuleCopy(position?.settlementHoldDays ?? 4)}</p>
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Waiting after show</p>
                  <p className="font-mono text-[14px] font-semibold tabular-nums text-ink">{money(position?.settlementWaitCents)}</p>
                  {position?.nextPayableAt ? <p className="text-[11px] text-ink-3">next {when(position.nextPayableAt)}</p> : null}
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Held until event</p>
                  <p className="font-mono text-[14px] font-semibold tabular-nums text-ink">{money(position?.heldUntilEventCents)}</p>
                  <p className="text-[11px] text-ink-3">incl. cancelled events</p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-[12px]">
                  <thead>
                    <tr className="text-left font-mono text-[10px] uppercase tracking-wider text-ink-3">
                      <th className="pb-2 font-medium">Event</th>
                      <th className="pb-2 font-medium">Why</th>
                      <th className="pb-2 text-right font-medium">Net</th>
                      <th className="pb-2 text-right font-medium">Hold</th>
                      <th className="pb-2 text-right font-medium">Held</th>
                      <th className="pb-2 text-right font-medium">Payable from</th>
                    </tr>
                  </thead>
                  <tbody className="text-ink">
                    {profile.holds.map((h) => (
                      <tr key={h.event_id} className="border-t border-line">
                        <td className="py-2">{h.event_title}</td>
                        <td className="py-2 text-ink-3">{payoutHoldSourceLabel(h.source)}</td>
                        <td className="py-2 text-right font-mono tabular-nums">{money(h.event_net_cents)}</td>
                        <td className="py-2 text-right font-mono tabular-nums">{formatHoldBps(h.hold_bps)}</td>
                        <td className="py-2 text-right font-mono tabular-nums">{money(h.held_cents)}</td>
                        <td className="py-2 text-right font-mono tabular-nums">{h.source === "cancelled" || h.source === "unknown_event" ? "Refund path" : when(h.releases_at)}</td>
                      </tr>
                    ))}
                    {!profile.holds.length ? (
                      <tr>
                        <td colSpan={6} className="py-4 text-center text-ink-3">No ticket money for this promoter yet.</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <form action={setPromoterOverrideAction} className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line p-4">
                  <input type="hidden" name="org" value={orgId} />
                  <p className="text-[13px] font-semibold text-ink">Override for this promoter</p>
                  <p className="text-[11px] text-ink-3">
                    Current:{" "}
                    {profile.override
                      ? describeValue({ tier_id: profile.override.tier_id, hold_bps: profile.override.hold_bps }, tierNames)
                      : "none"}
                    . A hold percentage wins over the tier. First-time promoters stay at 100% either way.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className={labelClass}>
                      Tier
                      <select name="tier_id" className={inputClass} defaultValue={profile.override?.tier_id ?? ""}>
                        <option value="">From track record</option>
                        {tiers.map((t) => (
                          <option key={t.id} value={t.id}>{t.name} ({formatHoldBps(t.pre_event_hold_bps)})</option>
                        ))}
                      </select>
                    </label>
                    <label className={labelClass}>
                      Hold before the show (%)
                      <input
                        name="hold_percent"
                        inputMode="decimal"
                        className={inputClass}
                        placeholder="Leave empty to use the tier"
                        defaultValue={profile.override?.hold_bps != null ? String(profile.override.hold_bps / 100) : ""}
                      />
                    </label>
                  </div>
                  <label className={labelClass}>
                    Reason (logged)
                    <input name="reason" required minLength={3} className={inputClass} />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" size="sm" variant="accent">Save override</Button>
                    {profile.override ? (
                      <Button type="submit" size="sm" variant="ghost" name="clear" value="1">Clear override</Button>
                    ) : null}
                  </div>
                </form>

                <form action={setEventOverrideAction} className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line p-4">
                  <input type="hidden" name="org" value={orgId} />
                  <p className="text-[13px] font-semibold text-ink">Override for one event</p>
                  <p className="text-[11px] text-ink-3">
                    {profile.event_overrides.length
                      ? profile.event_overrides
                          .map((o) => `${eventTitles.get(o.event_id) ?? shortId(o.event_id)}: ${formatHoldBps(o.hold_bps)}`)
                          .join(" · ")
                      : "No event overrides."}
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className={labelClass}>
                      Event
                      <select name="event_id" required className={inputClass} defaultValue="">
                        <option value="" disabled>Choose…</option>
                        {orgEvents.map((e) => (
                          <option key={e.id} value={e.id}>{e.title} · {when(e.starts_at)}</option>
                        ))}
                      </select>
                    </label>
                    <label className={labelClass}>
                      Hold before the show (%)
                      <input name="hold_percent" inputMode="decimal" className={inputClass} placeholder="0 to 100" />
                    </label>
                  </div>
                  <label className={labelClass}>
                    Reason (logged)
                    <input name="reason" required minLength={3} className={inputClass} />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" size="sm" variant="accent">Save event override</Button>
                    <Button type="submit" size="sm" variant="ghost" name="clear" value="1">Clear for this event</Button>
                  </div>
                </form>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line p-4">
                  <p className="text-[13px] font-semibold text-ink">Money owed to Ticketiv</p>
                  <p className="text-[11px] text-ink-3">
                    Fans get the full ticket price back and the Ticketiv fee is kept, so a refund can leave the promoter owing
                    the fee. It comes out of their next payout.
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Owed now</p>
                      <p className="font-mono text-[14px] font-semibold tabular-nums text-ink">{money(profile.owed?.owed_cents)}</p>
                      <p className="text-[11px] text-ink-3">of which fee gaps {money(profile.owed?.fee_gap_owed_cents)}</p>
                    </div>
                    <div>
                      <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Fee gaps, all time</p>
                      <p className="font-mono text-[14px] font-semibold tabular-nums text-ink">{money(profile.owed?.fee_gap_total_cents)}</p>
                    </div>
                  </div>
                  {profile.fee_debts.length ? (
                    <ul className="flex flex-col gap-1 text-[11px] text-ink-2">
                      {profile.fee_debts.slice(0, 20).map((d) => (
                        <li key={d.id} className="flex flex-wrap justify-between gap-2">
                          <span>
                            {eventTitles.get(d.event_id ?? "") ?? shortId(d.event_id)} ·{" "}
                            {d.order_id ? (
                              <Link className="text-accent hover:underline" href={`/super-admin/order/${d.order_id}#refunds`}>order</Link>
                            ) : "order"}{" "}
                            · refund {d.refund_status}
                          </span>
                          <span className="font-mono tabular-nums">{money(d.amount_cents, d.currency)} · {when(d.created_at)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-[11px] text-ink-3">No fee gaps recorded.</p>
                  )}
                </div>

                <form action={setSettlementWaitAction} className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line p-4">
                  <input type="hidden" name="org" value={orgId} />
                  <p className="text-[13px] font-semibold text-ink">Settlement wait</p>
                  <p className="text-[11px] text-ink-3">
                    An event&apos;s ticket money becomes payable {profile.settlement_hold_days} day
                    {profile.settlement_hold_days === 1 ? "" : "s"} after that event ends
                    {profile.settlement_override ? ` (owner override; default 4: ${profile.settlement_override.reason})` : " (default)"}.
                    The wait counts from the end of the show, not from the sale.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-[0.5fr_1fr]">
                    <label className={labelClass}>
                      Days
                      <input name="days" inputMode="numeric" className={inputClass} defaultValue={String(profile.settlement_hold_days)} />
                    </label>
                    <label className={labelClass}>
                      Reason (logged)
                      <input name="reason" required minLength={3} className={inputClass} />
                    </label>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" size="sm" variant="accent">Save wait</Button>
                    {profile.settlement_override ? (
                      <Button type="submit" size="sm" variant="ghost" name="clear" value="1">Back to 4 days</Button>
                    ) : null}
                  </div>
                </form>
              </div>

              <form action={bulkRefundCancelledEventAction} className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line p-4">
                <input type="hidden" name="org" value={orgId} />
                <p className="text-[13px] font-semibold text-ink">Refund every fan of a cancelled event</p>
                <p className="text-[11px] text-ink-3">
                  One refund per paid order, at the full ticket price; the Ticketiv fee is kept. Each refund goes through the
                  held-money check: any the promoter&apos;s money can&apos;t cover is not sent and is listed under refund shortfalls.
                  Orders with a refund already in progress are skipped. Safe to run again.
                </p>
                <div className="grid gap-3 sm:grid-cols-[1fr_1fr_0.6fr_auto] sm:items-end">
                  <label className={labelClass}>
                    Cancelled event
                    <select name="event_id" required className={inputClass} defaultValue="">
                      <option value="" disabled>Choose…</option>
                      {orgEvents.filter((e) => e.cancelled_at).map((e) => (
                        <option key={e.id} value={e.id}>{e.title} · {when(e.starts_at)}</option>
                      ))}
                    </select>
                  </label>
                  <label className={labelClass}>
                    Reason (logged)
                    <input name="reason" required minLength={3} className={inputClass} />
                  </label>
                  <label className={labelClass}>
                    Type &ldquo;refund&rdquo;
                    <input name="confirm" required pattern="refund" className={inputClass} autoComplete="off" />
                  </label>
                  <Button type="submit" size="sm" variant="outline">Refund all</Button>
                </div>
              </form>

              <form action={markNoShowAction} className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line p-4">
                <input type="hidden" name="org" value={orgId} />
                <p className="text-[13px] font-semibold text-ink">Mark an event as a no-show</p>
                <p className="text-[11px] text-ink-3">
                  For an event that did not take place. It is treated as cancelled: its money stays fully held and fans are
                  refunded the face value.
                </p>
                <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                  <label className={labelClass}>
                    Event
                    <select name="event_id" required className={inputClass} defaultValue="">
                      <option value="" disabled>Choose…</option>
                      {orgEvents.filter((e) => !e.cancelled_at).map((e) => (
                        <option key={e.id} value={e.id}>{e.title} · {when(e.starts_at)}</option>
                      ))}
                    </select>
                  </label>
                  <label className={labelClass}>
                    Reason (logged)
                    <input name="reason" required minLength={3} className={inputClass} />
                  </label>
                  <Button type="submit" size="sm" variant="outline">Mark no-show</Button>
                </div>
              </form>
            </div>
          ) : null}
        </CardBody>
      </Card>

      {/* ── Tiers ──────────────────────────────────────────────────── */}
      <Card>
        <CardBody className="p-5">
          <p className="text-h3">Promoter tiers</p>
          <p className="mt-1 text-[12px] text-ink-3">
            A promoter is in the highest active tier whose thresholds they meet. &ldquo;Shows completed&rdquo; counts events that
            have taken place with at least one paid order; lifetime net is their ticket money from those shows after refunds.
            The new-promoter tier always holds 100%.
          </p>
          <p className="mt-2 rounded-[var(--radius)] bg-warning-soft px-3 py-2 text-[12px] text-ink">
            Since 23 Dec 2026 no ticket money is paid out before a show: each event&apos;s money becomes payable only once the
            settlement wait after the show has passed. Tier and override percentages are kept and logged but don&apos;t change
            payouts while that rule stands. To pay a promoter sooner, shorten their settlement wait.
          </p>
        </CardBody>
        <CardDivider />
        <div className="divide-y divide-line">
          {[...tiers, null].map((t) => (
            <form key={t?.id ?? "new-tier"} action={saveTierAction} className="grid gap-2 px-5 py-4 lg:grid-cols-[1fr_1.3fr_0.6fr_0.8fr_0.8fr_1fr_1.4fr_auto] lg:items-end">
              {orgId ? <input type="hidden" name="org" value={orgId} /> : null}
              <label className={labelClass}>
                Key
                <input name="key" required defaultValue={t?.key ?? ""} readOnly={Boolean(t)} className={inputClass} placeholder="gold" />
              </label>
              <label className={labelClass}>
                Name
                <input name="name" required defaultValue={t?.name ?? ""} className={inputClass} />
              </label>
              <label className={labelClass}>
                Rank
                <input name="rank" required inputMode="numeric" defaultValue={t?.rank ?? tiers.length} className={inputClass} />
              </label>
              <label className={labelClass}>
                Hold %
                <input
                  name="hold_percent"
                  required
                  inputMode="decimal"
                  defaultValue={t ? String(t.pre_event_hold_bps / 100) : "100"}
                  readOnly={t?.key === "new"}
                  className={inputClass}
                />
              </label>
              <label className={labelClass}>
                Shows
                <input name="min_completed_events" required inputMode="numeric" defaultValue={t?.min_completed_events ?? 0} className={inputClass} />
              </label>
              <label className={labelClass}>
                Lifetime net (SZL)
                <input
                  name="min_lifetime_net"
                  required
                  inputMode="decimal"
                  defaultValue={t ? (t.min_lifetime_net_cents / 100).toFixed(2) : "0.00"}
                  className={inputClass}
                />
              </label>
              <label className={labelClass}>
                Reason (logged)
                <input name="reason" required minLength={3} className={inputClass} placeholder={t ? "Why this change" : "New tier"} />
              </label>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-[11px] text-ink-2">
                  <input type="checkbox" name="active" defaultChecked={t?.active ?? true} /> Active
                </label>
                <Button type="submit" size="sm" variant={t ? "outline" : "accent"}>{t ? "Save" : "Add tier"}</Button>
              </div>
            </form>
          ))}
        </div>
      </Card>

      {/* ── Change log ─────────────────────────────────────────────── */}
      <Card>
        <CardBody className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-h3">Change log</p>
              <p className="mt-1 text-[12px] text-ink-3">Every tier change, override and no-show: who, when, old and new value. Append-only.</p>
            </div>
            <Link href="/super-admin/audit?table=payout_hold_overrides" className="text-[12px] font-semibold text-accent underline-offset-4 hover:underline">
              Open audit log
            </Link>
          </div>
        </CardBody>
        <CardDivider />
        <div className="divide-y divide-line">
          {log.map((row) => (
            <div key={row.id} className="grid gap-1 px-5 py-3 text-[12px] sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="flex flex-col gap-0.5">
                <span className="text-ink">
                  <span className="font-semibold">{row.kind.replace(/_/g, " ")}</span>
                  {row.org_id ? ` · ${orgNames.get(row.org_id) ?? shortId(row.org_id)}` : ""}
                  {row.event_id ? ` · event ${shortId(row.event_id)}` : ""}: {describeValue(row.old_value, tierNames)} →{" "}
                  {describeValue(row.new_value, tierNames)}
                </span>
                {row.reason ? <span className="text-ink-3">{row.reason}</span> : null}
              </div>
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-3 sm:text-right">
                {when(row.changed_at)} · {shortId(row.actor_id)}
              </span>
            </div>
          ))}
          {!log.length ? <div className="px-5 py-6 text-center text-[13px] text-ink-3">No changes yet.</div> : null}
        </div>
      </Card>
    </main>
  )
}
