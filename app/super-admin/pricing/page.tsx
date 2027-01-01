import Link from "next/link"
import { DEFAULT_EVENT_TIME_ZONE } from "@ticketiv/shared"
import { Card, CardBody, CardDivider } from "@/components/quiet/ui/card"
import { Chip } from "@/components/quiet/ui/chip"
import { createAdminClient } from "@/lib/supabase/admin"
import { requireAdminRole } from "@/lib/super-admin/auth"
import { formatPlatformFeeRate, rateFromSettingRow } from "@/lib/fees/platform-fee"
import { PlatformFeeForm } from "./PlatformFeeForm"
import { setPayoutFeeAction } from "./actions"

export const dynamic = "force-dynamic"
export const metadata = { title: "Pricing & fees · Super admin" }

type FeeSettingRow = {
  id: string
  percent_bps: number
  fixed_per_ticket_cents: number
  min_per_ticket_cents: number
  currency: string
  active: boolean
  effective_from: string
  created_by: string | null
}

function formatDate(value: string | null | undefined) {
  if (!value) return "—"
  return new Intl.DateTimeFormat("en-SZ", { timeZone: DEFAULT_EVENT_TIME_ZONE,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value))
}

function shortId(value: string | null | undefined) {
  if (!value) return "system"
  return `${value.slice(0, 8)}…${value.slice(-4)}`
}

/**
 * `/super-admin/pricing` — Ticketiv's platform fee. One rate for every
 * organisation: a percentage of each ticket plus a fixed amount per ticket,
 * never less than a minimum per ticket (TICK-539),
 * deducted from organizer payouts (buyers pay the ticket price). Stored in
 * public.platform_fee_settings and changed via admin_set_platform_fee.
 */
export default async function SuperAdminPricingPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string }>
}) {
  await requireAdminRole(["super_admin"])
  const params = searchParams ? await searchParams : {}
  const admin = createAdminClient()

  const { data, error } = await (admin as any)
    .from("platform_fee_settings")
    .select("id, percent_bps, fixed_per_ticket_cents, min_per_ticket_cents, currency, active, effective_from, created_by")
    .order("effective_from", { ascending: false })
    .limit(50)
  if (error) throw new Error(error.message)

  // TICK-350: the flat fee taken from each organiser payout.
  const { data: payoutFeeRow, error: payoutFeeError } = await (admin as any)
    .from("payout_fee_settings")
    .select("fee_cents, currency, effective_from")
    .eq("active", true)
    .maybeSingle()
  if (payoutFeeError) throw new Error(payoutFeeError.message)
  const payoutFee = payoutFeeRow as { fee_cents: number; currency: string; effective_from: string } | null

  const settings = (data ?? []) as FeeSettingRow[]
  const active = settings.find((row) => row.active) ?? null
  const current = rateFromSettingRow(active)

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col gap-2">
        <div className="font-mono text-[10px] uppercase tracking-wider text-ink-3">MONEY / PRICING</div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-h1">Pricing & fees</h1>
          <Chip size="sm" variant="muted">Super admin only</Chip>
        </div>
        <p className="max-w-3xl text-[13px] leading-5 text-ink-3">
          Ticketiv&apos;s fee on every ticket sold through the platform. One rate applies to all organisations. It is
          deducted from the organizer&apos;s payout; buyers pay only the ticket price.
        </p>
      </div>

      {params.status === "payout_fee_updated" ? (
        <Card className="border-accent/30">
          <CardBody className="p-4">
            <p className="text-[13px] font-semibold text-ink">
              Payout fee saved. New payouts take {payoutFee ? `${payoutFee.currency} ${(payoutFee.fee_cents / 100).toFixed(2)}` : "no fee"}.
            </p>
          </CardBody>
        </Card>
      ) : null}

      {params.status === "fee_updated" ? (
        <Card className="border-accent/30">
          <CardBody className="p-4">
            <p className="text-[13px] font-semibold text-ink">Platform fee saved. New orders use {formatPlatformFeeRate(current)}.</p>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardBody className="p-5">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-h3">Platform fee</p>
              <p className="mt-1 text-[12px] text-ink-3">
                {active ? `In effect since ${formatDate(active.effective_from)}` : "No fee has been set yet."}
              </p>
            </div>
            <div className="text-right">
              <p className="font-mono text-[10px] uppercase tracking-wider text-ink-3">Current</p>
              <p className="font-mono text-[18px] font-semibold tabular-nums text-ink">{formatPlatformFeeRate(current)}</p>
            </div>
          </div>
          <PlatformFeeForm current={current} />
        </CardBody>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1.3fr_0.7fr]">
        <Card>
          <CardBody className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-h3">Fee history</p>
                <p className="mt-1 text-[12px] text-ink-3">Every rate that has applied, newest first.</p>
              </div>
              <Link href="/super-admin/audit?table=platform_fee_settings" className="text-[12px] font-semibold text-accent underline-offset-4 hover:underline">
                Open audit log
              </Link>
            </div>
          </CardBody>
          <CardDivider />
          <div className="divide-y divide-line">
            {settings.map((row) => (
              <div key={row.id} className="grid gap-1 px-5 py-3.5 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[13px] font-semibold tabular-nums text-ink">
                    {formatPlatformFeeRate(rateFromSettingRow(row))}
                  </span>
                  {row.active ? <Chip size="sm" variant="accent">Current</Chip> : null}
                </div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-3 sm:text-right">
                  {formatDate(row.effective_from)} · {shortId(row.created_by)}
                </div>
              </div>
            ))}
            {!settings.length ? (
              <div className="px-5 py-8 text-center text-[13px] text-ink-3">No platform fee has been recorded yet.</div>
            ) : null}
          </div>
        </Card>

        <Card>
          <CardBody className="p-5">
            <p className="text-h3">Payout fee</p>
            <p className="mt-2 text-[12px] leading-5 text-ink-3">
              A flat fee taken from each organiser payout, never from ticket sales. Organisers see it before they
              confirm a payout, and each payout keeps the fee it was requested with.
            </p>
            <p className="mt-3 font-mono text-[18px] font-semibold tabular-nums text-ink">
              {payoutFee ? `${payoutFee.currency} ${(payoutFee.fee_cents / 100).toFixed(2)}` : "Not set"}
            </p>
            {payoutFee ? <p className="text-[11px] text-ink-3">In effect since {formatDate(payoutFee.effective_from)}</p> : null}
            <form action={setPayoutFeeAction} className="mt-3 flex items-end gap-2">
              <label className="flex flex-1 flex-col gap-1">
                <span className="text-label">New fee per payout</span>
                <input
                  name="payout_fee"
                  inputMode="decimal"
                  defaultValue={payoutFee ? (payoutFee.fee_cents / 100).toFixed(2) : "35.00"}
                  className="rounded-md border border-line-2 bg-surface px-3 py-2 font-mono text-[14px] text-ink outline-none focus:border-accent"
                />
              </label>
              <button type="submit" className="rounded-md border border-line-2 px-3 py-2 text-[12px] font-semibold text-ink hover:bg-surface-2">
                Save
              </button>
            </form>
            <div className="mt-4 flex flex-col gap-2">
              <Link href="/super-admin/payout-holds" className="inline-flex text-[12px] font-semibold text-accent underline-offset-4 hover:underline">
                Payout holds and promoter tiers
              </Link>
              <Link href="/super-admin/payouts" className="inline-flex text-[12px] font-semibold text-accent underline-offset-4 hover:underline">
                Open payout operations
              </Link>
            </div>
          </CardBody>
        </Card>
      </div>
    </main>
  )
}
