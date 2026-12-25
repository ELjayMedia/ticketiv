import "server-only"

import { createAdminClient } from "@/lib/supabase/admin"
import { untyped } from "@/lib/data/admin/console"

import {
  eswatiniDayWindow,
  sumDailyTotals,
  TAKEN_PAYMENT_STATUSES,
  type DailyTotals,
  type TotalsPayment,
  type TotalsRefund,
} from "./n8n-backoffice-core"

// TICK-544 — service-role reads for the n8n nightly totals. Read only; no fan
// fields are selected, only amounts, providers and counts.

const PAGE = 1000

async function pages<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await fetchPage(from, from + PAGE - 1)
    if (error) throw new Error("daily_totals_unavailable")
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) return rows
  }
}

interface PaymentRow {
  provider: string
  amount_cents: number
  currency: string
  orders: { processor_fee_cents: number | null } | null
}

interface RefundRow {
  amount_cents: number
  currency: string
  payments: { provider: string } | null
}

export async function readDailyTotals(day: string): Promise<DailyTotals> {
  const { from, to } = eswatiniDayWindow(day)
  const db = untyped(createAdminClient())

  const [paymentRows, refundRows, sms] = await Promise.all([
    pages<PaymentRow>((start, end) =>
      db
        .from("payments")
        .select("provider, amount_cents, currency, orders(processor_fee_cents)")
        .in("status", [...TAKEN_PAYMENT_STATUSES])
        .gte("created_at", from)
        .lt("created_at", to)
        .order("id")
        .range(start, end),
    ),
    pages<RefundRow>((start, end) =>
      db
        .from("refunds")
        .select("amount_cents, currency, payments(provider)")
        .eq("status", "processed")
        .gte("processed_at", from)
        .lt("processed_at", to)
        .order("id")
        .range(start, end),
    ),
    db
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("channel", "sms")
      .eq("status", "sent")
      .gte("sent_at", from)
      .lt("sent_at", to),
  ])
  if (sms.error) throw new Error("daily_totals_unavailable")

  const payments: TotalsPayment[] = paymentRows.map((p) => ({
    provider: p.provider,
    amountCents: p.amount_cents,
    currency: p.currency,
    processorFeeCents: p.orders?.processor_fee_cents ?? null,
  }))
  const refunds: TotalsRefund[] = refundRows.map((r) => ({
    provider: r.payments?.provider ?? "",
    amountCents: r.amount_cents,
    currency: r.currency,
  }))
  return sumDailyTotals(day, payments, refunds, sms.count ?? 0)
}
