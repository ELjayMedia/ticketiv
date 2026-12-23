import "server-only"

import { APP_URL } from "@/lib/env"
import { createAdminClient } from "@/lib/supabase/admin"
import { personName, untyped } from "@/lib/data/admin/console"
import { orderRef } from "@/lib/super-admin/console"

import {
  maskPhone,
  MAX_RECORDS,
  sameEmail,
  samePhone,
  summariseRefunds,
  withinLookback,
  type SupportLookupInput,
  type SupportLookupPerson,
  type SupportLookupRecord,
  type SupportLookupResult,
} from "./support-lookup-core"

// TICK-543 — read-only lookup for the support panel (AGENCY-147). Service-role
// reads only. Reuses the admin console search (TICK-464) so support and the
// panel find the same orders. No card, MoMo or account numbers leave here.

interface OrderHit {
  order_id: string
  status: string
  total_cents: number | null
  currency: string | null
  buyer_email: string | null
  buyer_id: string | null
  event_id: string | null
  event_title: string | null
  item_count: number | null
  created_at: string
}

interface PersonHit {
  user_id: string
  email: string | null
  display_name: string | null
  name: string | null
  surname: string | null
  phone: string | null
}

const ADMIN_BASE = APP_URL.replace(/\/$/, "")

export async function lookupSupport(input: SupportLookupInput): Promise<SupportLookupResult> {
  const admin = createAdminClient()
  const db = untyped(admin)
  const term = input.email ?? input.reference ?? input.phoneDigits ?? ""

  const [ordersRes, peopleRes] = await Promise.all([
    db.rpc("admin_search_orders", { p_query: term, p_limit: 50 }),
    input.reference && !input.email && !input.phoneDigits
      ? Promise.resolve({ data: [] })
      : db.rpc("admin_search_people", { p_query: input.email ?? input.phoneDigits, p_limit: 10 }),
  ])
  if (ordersRes.error || peopleRes.error) throw new Error("support_lookup_unavailable")

  // The search functions match substrings; the panel shows exact matches only.
  const people = ((peopleRes.data ?? []) as PersonHit[]).filter((p) =>
    input.email ? sameEmail(p.email, input.email) : samePhone(p.phone, input.phoneDigits),
  )
  const person = people[0] ?? null

  let orders = ((ordersRes.data ?? []) as OrderHit[]).filter((o) => withinLookback(o.created_at))
  if (input.email) {
    orders = orders.filter((o) => sameEmail(o.buyer_email, input.email) || (person && o.buyer_id === person.user_id))
  } else if (input.phoneDigits) {
    const ids = orders.map((o) => o.order_id)
    const phones = ids.length
      ? await admin.from("orders").select("id, buyer_phone, phone").in("id", ids)
      : { data: [], error: null }
    if (phones.error) throw new Error("support_lookup_unavailable")
    const byId = new Map(
      ((phones.data ?? []) as Array<{ id: string; buyer_phone: string | null; phone: string | null }>).map((r) => [r.id, r]),
    )
    orders = orders.filter((o) => {
      const row = byId.get(o.order_id)
      return samePhone(row?.buyer_phone ?? row?.phone, input.phoneDigits) || (person && o.buyer_id === person.user_id)
    })
  }

  const truncated = orders.length > MAX_RECORDS
  orders = orders.slice(0, MAX_RECORDS)
  const records = await enrich(admin, orders)

  const personOut: SupportLookupPerson | null = person
    ? {
        name: personName(person),
        email: person.email,
        phone_masked: maskPhone(person.phone),
        admin_url: `${ADMIN_BASE}/super-admin/people/${person.user_id}`,
      }
    : null

  return { business: "ticketiv", matched: Boolean(personOut || records.length), person: personOut, records, truncated }
}

async function enrich(admin: ReturnType<typeof createAdminClient>, orders: OrderHit[]): Promise<SupportLookupRecord[]> {
  if (orders.length === 0) return []
  const orderIds = orders.map((o) => o.order_id)
  const eventIds = [...new Set(orders.map((o) => o.event_id).filter((id): id is string => Boolean(id)))]

  const [eventsRes, paymentsRes] = await Promise.all([
    eventIds.length
      ? admin.from("events").select("id, starts_at").in("id", eventIds)
      : Promise.resolve({ data: [], error: null }),
    admin.from("payments").select("id, order_id, provider, status, created_at").in("order_id", orderIds),
  ])
  if (eventsRes.error || paymentsRes.error) throw new Error("support_lookup_unavailable")

  const payments = (paymentsRes.data ?? []) as Array<{
    id: string
    order_id: string
    provider: string
    status: string | null
    created_at: string | null
  }>
  const refundsRes = payments.length
    ? await admin.from("refunds").select("payment_id, status").in("payment_id", payments.map((p) => p.id))
    : { data: [], error: null }
  if (refundsRes.error) throw new Error("support_lookup_unavailable")

  const startsAt = new Map(((eventsRes.data ?? []) as Array<{ id: string; starts_at: string | null }>).map((e) => [e.id, e.starts_at]))
  const latestPayment = new Map<string, (typeof payments)[number]>()
  for (const p of payments) {
    const current = latestPayment.get(p.order_id)
    if (!current || (p.created_at ?? "") > (current.created_at ?? "")) latestPayment.set(p.order_id, p)
  }
  const refundsByPayment = new Map<string, string[]>()
  for (const r of (refundsRes.data ?? []) as Array<{ payment_id: string; status: string }>) {
    refundsByPayment.set(r.payment_id, [...(refundsByPayment.get(r.payment_id) ?? []), r.status])
  }

  return orders.map((o) => {
    const orderPayments = payments.filter((p) => p.order_id === o.order_id)
    const refundStatuses = orderPayments.flatMap((p) => refundsByPayment.get(p.id) ?? [])
    return {
      kind: "order",
      ref: orderRef(o.order_id),
      title: o.event_title ?? "Ticketiv order",
      date: o.event_id ? (startsAt.get(o.event_id) ?? null) : null,
      date_label: "Event date",
      item_count: o.item_count ?? 0,
      amount_cents: o.total_cents ?? 0,
      currency: o.currency ?? "SZL",
      rail: latestPayment.get(o.order_id)?.provider ?? null,
      payment_status: o.status,
      refund_status: o.status === "refunded" ? "refunded" : summariseRefunds(refundStatuses),
      created_at: o.created_at,
      admin_url: `${ADMIN_BASE}/super-admin/order/${o.order_id}`,
    }
  })
}
