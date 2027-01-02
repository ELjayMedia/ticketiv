import { NextResponse, type NextRequest } from "next/server"

import { isEventManager } from "@/lib/events/manage-access"
import { createAdminClient } from "@/lib/supabase/admin"
import { getAuthUser } from "@/lib/auth/session"
import {
  isSupportedTicketCurrency,
  normalizeTicketCurrency,
} from "@/lib/payments/ticket-currency"
import {
  isPerOrderLimitWithinBuyerLimit,
  isValidOptionalPurchaseLimit,
  parseOptionalPurchaseLimit,
} from "@/lib/tickets/purchase-limits"
import { parsePaymentProviderList } from "@/lib/payments/availability-core"
import { ticketPaymentMethodsError } from "@/lib/payments/ticket-payment-methods"
import { ticketTypeSaveError } from "@/lib/tickets/ticket-type-save"

type RouteContext = { params: Promise<{ eventId: string; ticketTypeId: string }> }

const SALES_STATUSES = new Set(["on_sale", "paused", "sold_out", "hidden"])

async function getUserId() {
  return (await getAuthUser())?.id ?? null
}

async function loadManageContext(admin: ReturnType<typeof createAdminClient>, eventId: string, userId: string) {
  const { data: event, error } = await admin.from("events").select("id, org_id").eq("id", eventId).maybeSingle()
  if (error) throw error
  if (!event) return { allowed: false, event: null }

  const { data: globalAdmin } = await admin.from("admin_users").select("role_tier").eq("user_id", userId).eq("active", true).maybeSingle()
  if (globalAdmin && globalAdmin.role_tier !== "read_only_admin") return { allowed: true, event }

  return { allowed: await isEventManager(admin, event, userId), event }
}

function parsePatchPayload(body: any) {
  const patch: Record<string, any> = {}
  const channelPatch: Record<string, any> = {}

  if (typeof body.name === "string") patch.name = body.name.trim()
  if (body.price !== undefined) patch.price_cents = Math.round(Number(body.price) * 100)
  if (body.quota !== undefined) patch.quota = Number.parseInt(String(body.quota), 10)
  if (body.per_user_limit !== undefined) patch.per_user_limit = parseOptionalPurchaseLimit(body.per_user_limit)
  if (typeof body.currency === "string") patch.currency = normalizeTicketCurrency(body.currency)
  if (typeof body.sales_status === "string") patch.sales_status = body.sales_status
  if (body.is_reserved_seating !== undefined) patch.is_reserved_seating = Boolean(body.is_reserved_seating)
  if (body.online_quota !== undefined) channelPatch.quota = Number.parseInt(String(body.online_quota), 10)
  if (body.online_per_order_limit !== undefined) channelPatch.per_order_limit = parseOptionalPurchaseLimit(body.online_per_order_limit)
  const paymentProviders = body.payment_providers !== undefined ? parsePaymentProviderList(body.payment_providers) : null
  if (paymentProviders?.ok) patch.payment_providers = paymentProviders.providers

  return { patch, channelPatch, paymentProvidersError: paymentProviders && !paymentProviders.ok ? paymentProviders.error : null }
}

function validatePatch(
  patch: Record<string, any>,
  channelPatch: Record<string, any>,
  current: {
    quota: number
    perUserLimit: number | null
    onlineQuota: number | null
    perOrderLimit: number | null
  },
) {
  if (patch.name !== undefined && !patch.name) return "Ticket name is required"
  if (patch.price_cents !== undefined && (!Number.isFinite(patch.price_cents) || patch.price_cents < 0)) return "Ticket price must be zero or more"
  if (patch.quota !== undefined && (!Number.isFinite(patch.quota) || patch.quota < 0)) return "Ticket quantity must be zero or more"
  if (patch.per_user_limit !== undefined && !isValidOptionalPurchaseLimit(patch.per_user_limit)) return "Per-user limit must be a positive whole number or left blank"
  if (patch.currency !== undefined && !isSupportedTicketCurrency(patch.currency)) return "Choose ZAR for Paystack or SZL for MTN MoMo"
  if (patch.sales_status !== undefined && !SALES_STATUSES.has(patch.sales_status)) return "Invalid ticket sales status"
  if (channelPatch.quota !== undefined && (!Number.isFinite(channelPatch.quota) || channelPatch.quota < 0)) return "Online channel quota must be zero or more"
  if (channelPatch.per_order_limit !== undefined && !isValidOptionalPurchaseLimit(channelPatch.per_order_limit)) return "Online per-order limit must be a positive whole number or left blank"

  const nextQuota = patch.quota ?? current.quota
  const nextOnlineQuota = channelPatch.quota ?? current.onlineQuota
  if (nextOnlineQuota != null && nextOnlineQuota > nextQuota) return "Online channel quota cannot exceed total quantity"

  const nextPerUserLimit = patch.per_user_limit !== undefined ? patch.per_user_limit : current.perUserLimit
  const nextPerOrderLimit = channelPatch.per_order_limit !== undefined ? channelPatch.per_order_limit : current.perOrderLimit
  if (!isPerOrderLimitWithinBuyerLimit(nextPerUserLimit, nextPerOrderLimit)) return "Online per-order limit cannot exceed the per-buyer limit"
  return null
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const { eventId, ticketTypeId } = await context.params
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const admin = createAdminClient()
  const { allowed, event } = await loadManageContext(admin, eventId, userId)
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 })
  if (!allowed) return NextResponse.json({ error: "Permission denied" }, { status: 403 })

  const { data: existing, error: loadError } = await admin
    .from("ticket_types")
    .select("id, event_id, name, quota, currency, per_user_limit, sales_status, payment_providers, ticket_type_channels(channel, quota, per_order_limit)")
    .eq("id", ticketTypeId)
    .eq("event_id", eventId)
    .maybeSingle()

  if (loadError) return NextResponse.json({ error: loadError.message }, { status: 400 })
  if (!existing) return NextResponse.json({ error: "Ticket type not found" }, { status: 404 })

  const body = await request.json().catch(() => ({}))
  const { patch, channelPatch, paymentProvidersError } = parsePatchPayload(body)
  if (paymentProvidersError) return NextResponse.json({ error: paymentProvidersError }, { status: 400 })
  const onlineChannel = existing.ticket_type_channels?.find((channel) => channel.channel === "online")
  const validationError = validatePatch(patch, channelPatch, {
    quota: existing.quota,
    perUserLimit: existing.per_user_limit,
    onlineQuota: onlineChannel?.quota ?? null,
    perOrderLimit: onlineChannel?.per_order_limit ?? null,
  })
  if (validationError) return NextResponse.json({ error: validationError }, { status: 400 })

  if (patch.payment_providers !== undefined || patch.currency !== undefined) {
    const methodsError = await ticketPaymentMethodsError(
      admin,
      eventId,
      patch.payment_providers ?? (existing.payment_providers ?? []),
      patch.currency ?? existing.currency,
    )
    if (methodsError) return NextResponse.json({ error: methodsError }, { status: 400 })
  }

  if (patch.sales_status === "paused" && existing.sales_status !== "paused") {
    patch.sales_paused_at = new Date().toISOString()
    patch.sales_pause_reason = "Paused from ticket builder"
  }
  if (patch.sales_status && patch.sales_status !== "paused") {
    patch.sales_paused_at = null
    patch.sales_pause_reason = null
  }

  // One transaction: the ticket type, its online channel and the audit row
  // (TICK-575). If the channel can't be saved, the ticket type isn't either.
  const db = admin as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string; details?: string; hint?: string } | null }> }
  const { data: ticket, error } = await db.rpc("fn_save_ticket_type", {
    p_event_id: eventId,
    p_ticket_type_id: ticketTypeId,
    p_fields: patch,
    p_channel: channelPatch,
    p_actor_id: userId,
    p_audit: { event_id: eventId, patch, channel_patch: channelPatch },
  })

  if (error) {
    const { status, message } = ticketTypeSaveError(error)
    if (status >= 500) console.error("[tickets] fn_save_ticket_type failed", error)
    return NextResponse.json({ error: message }, { status })
  }

  return NextResponse.json({ ticket })
}

export async function DELETE(_request: NextRequest, context: RouteContext) {
  const { eventId, ticketTypeId } = await context.params
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const admin = createAdminClient()
  const { allowed, event } = await loadManageContext(admin, eventId, userId)
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 })
  if (!allowed) return NextResponse.json({ error: "Permission denied" }, { status: 403 })

  const { data: existing, error: loadError } = await admin
    .from("ticket_types")
    .select("id, event_id, name")
    .eq("id", ticketTypeId)
    .eq("event_id", eventId)
    .maybeSingle()

  if (loadError) return NextResponse.json({ error: loadError.message }, { status: 400 })
  if (!existing) return NextResponse.json({ error: "Ticket type not found" }, { status: 404 })

  // One transaction (TICK-575): refuses a ticket type with tickets, and
  // otherwise deletes it with its channel rows and writes the audit row.
  const db = admin as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string; details?: string; hint?: string } | null }> }
  const { error } = await db.rpc("fn_delete_ticket_type", {
    p_event_id: eventId,
    p_ticket_type_id: ticketTypeId,
    p_actor_id: userId,
  })

  if (error) {
    const { status, message } = ticketTypeSaveError(error)
    if (status >= 500) console.error("[tickets] fn_delete_ticket_type failed", error)
    return NextResponse.json({ error: message }, { status })
  }

  return NextResponse.json({ ok: true })
}
