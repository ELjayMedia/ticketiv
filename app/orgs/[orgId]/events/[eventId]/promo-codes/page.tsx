import Link from "next/link"
import { redirect } from "next/navigation"

import { Icon } from "@/components/quiet/ui/icon"
import { requireEventManager } from "@/lib/organizer/access"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { PromoCodesManager, type PromoCodeRow } from "./_components/promo-codes-manager"

export const dynamic = "force-dynamic"
export const metadata = { title: "Promo codes" }

/**
 * `/orgs/[orgId]/events/[eventId]/promo-codes` — TICK-569. Organisers make
 * discount codes for this event. Reads are RLS-scoped (price_rules_select is
 * org managers only); writes go through fn_org_save_promo_code and
 * fn_org_set_promo_code_active.
 */
export default async function PromoCodesPage({ params }: { params: Promise<{ orgId: string; eventId: string }> }) {
  const { orgId, eventId } = await params
  await requireEventManager(orgId, eventId)

  const supabase = createServerSupabaseClient()
  if (!supabase) return redirect("/login")

  const { data: event } = await supabase
    .from("events")
    .select("id, title")
    .eq("id", eventId)
    .eq("org_id", orgId)
    .maybeSingle()
  if (!event) return redirect("/403")

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: rules } = await (supabase as any)
    .from("price_rules")
    .select("id, code, type, value_numeric, starts_at, ends_at, max_redemptions, per_user_limit, is_active, created_at")
    .eq("org_id", orgId)
    .eq("event_id", eventId)
    .not("code", "is", null)
    .in("type", ["percent_discount", "absolute_discount"])
    .order("created_at", { ascending: false })

  const ruleIds: string[] = (rules ?? []).map((r: { id: string }) => r.id)
  const used = new Map<string, number>()
  if (ruleIds.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: redemptions } = await (supabase as any)
      .from("price_rule_redemptions")
      .select("price_rule_id")
      .in("price_rule_id", ruleIds)
    for (const r of (redemptions ?? []) as { price_rule_id: string }[]) {
      used.set(r.price_rule_id, (used.get(r.price_rule_id) ?? 0) + 1)
    }
  }

  const rows: PromoCodeRow[] = (rules ?? []).map(
    (r: {
      id: string
      code: string
      type: string
      value_numeric: number | string
      starts_at: string | null
      ends_at: string | null
      max_redemptions: number | null
      per_user_limit: number | null
      is_active: boolean | null
    }) => ({
      id: r.id,
      code: r.code,
      discountType: r.type === "percent_discount" ? "percent" : "fixed",
      value: Number(r.value_numeric),
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      maxRedemptions: r.max_redemptions,
      perUserLimit: r.per_user_limit,
      isActive: r.is_active !== false,
      used: used.get(r.id) ?? 0,
    }),
  )

  return (
    <main className="flex-1 overflow-auto">
      <div className="container mx-auto flex flex-col gap-6 p-6">
        <div className="flex items-center gap-3">
          <Link
            href={`/orgs/${orgId}/events/${eventId}/tickets`}
            aria-label="Back to ticket types"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink hover:bg-bg"
          >
            <Icon name="chevL" size={16} />
          </Link>
          <div className="flex flex-col gap-1">
            <h1 className="text-h1">Promo codes</h1>
            <p className="text-[13px] text-ink-3">{event.title}</p>
          </div>
        </div>
        <p className="max-w-2xl text-[13px] leading-5 text-ink-2">
          Buyers enter a code at checkout to get money off their order. The discount comes off what you receive;
          Ticketiv&apos;s fee is still worked out on the full ticket price.
        </p>

        <PromoCodesManager orgId={orgId} eventId={eventId} rows={rows} />
      </div>
    </main>
  )
}
