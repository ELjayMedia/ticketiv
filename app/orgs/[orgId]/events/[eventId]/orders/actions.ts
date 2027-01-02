"use server"

import { revalidatePath } from "next/cache"
import { initiateRefund } from "@/lib/payments/refunds"
import { isRefundFundingShortfallError } from "@/lib/payments/refund-funding"
import { createAdminClient } from "@/lib/supabase/admin"
import { ORDER_SUPPORT_ROLES, TICKET_REVOKE_ROLES } from "@/lib/organizer/order-support-roles"
import { createServerSupabaseClient } from "@/lib/supabase-server"

// The order page uses the same role lists (TICK-577).
async function requireEventSupportAccess(orgId: string, eventId: string, allowedRoles: ReadonlySet<string> = ORDER_SUPPORT_ROLES) {
  const supabase = createServerSupabaseClient()
  if (!supabase) throw new Error("Not authenticated")

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) throw new Error("Not authenticated")

  const { data: member } = await supabase
    .from("org_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle()

  if (!member || !allowedRoles.has(String(member.role))) {
    throw new Error("Forbidden: finance or organizer admin access required")
  }

  const { data: event } = await supabase
    .from("events")
    .select("id")
    .eq("id", eventId)
    .eq("org_id", orgId)
    .maybeSingle()
  if (!event) throw new Error("Event not found")

  return { supabase, userId: user.id }
}

/**
 * TICK-540: a refund the promoter's held funds do not cover stays "requested"
 * and is flagged for the owner instead of being sent. Record that on the
 * order's audit trail and tell the organiser.
 */
async function holdRefundForReview(
  supabase: Awaited<ReturnType<typeof requireEventSupportAccess>>["supabase"],
  params: { orgId: string; eventId: string; userId: string; refundId: string; orderId: string; error: unknown },
) {
  if (!isRefundFundingShortfallError(params.error)) throw params.error
  const check = params.error.check
  await supabase.from("audit_log").insert({
    org_id: params.orgId,
    actor_id: params.userId,
    table_name: "refunds",
    record_id: params.refundId,
    action: "other",
    changes: {
      event_type: "refund_held_for_shortfall",
      refund_id: params.refundId,
      order_id: params.orderId,
      event_id: params.eventId,
      covered_cents: check.coveredCents,
      shortfall_cents: check.shortfallCents,
      currency: check.currency,
    },
  })
  revalidatePath(`/orgs/${params.orgId}/events/${params.eventId}/orders/${params.orderId}`)
  return {
    ok: true as const,
    refundId: params.refundId,
    heldForReview: true as const,
    message:
      "Your held ticket money doesn't cover this refund, so Ticketiv will review it before it is sent. " +
      "The request is saved and the buyer's ticket stays as it is until then.",
  }
}

/**
 * Next.js hides the message of an error thrown by a server action in
 * production, so refund problems are returned for the screen to show.
 */
async function reportRefundProblem<T>(run: () => Promise<T>) {
  try {
    return await run()
  } catch (error) {
    console.error("[organizer-refund] failed", error)
    return { ok: false as const, error: error instanceof Error ? error.message : "Failed to submit refund" }
  }
}

export async function initiateRefundAction(
  orgId: string,
  eventId: string,
  orderItemId: string,
  amountCents: number,
  reason: string,
) {
  return reportRefundProblem(() => initiateOrganizerRefund(orgId, eventId, orderItemId, amountCents, reason))
}

async function initiateOrganizerRefund(
  orgId: string,
  eventId: string,
  orderItemId: string,
  amountCents: number,
  reason: string,
) {
  const { supabase, userId } = await requireEventSupportAccess(orgId, eventId)
  const normalizedReason = reason.trim()
  if (!normalizedReason) throw new Error("Refund reason is required")
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error("Refund amount must be greater than zero")
  }

  // The finance role may refund but can't read orders or tickets with its own
  // session (RLS: owners and admins). The role and event were checked above;
  // the ticket's event and the order's organisation are checked below.
  const admin = createAdminClient()
  const { data: item } = await admin
    .from("order_items")
    .select("id, order_id, status, ticket_type_id, ticket_types!inner(event_id, price_cents)")
    .eq("id", orderItemId)
    .maybeSingle()

  if (!item) throw new Error("Order item not found")
  if ((item.ticket_types as any)?.event_id !== eventId) throw new Error("Order item not in this event")
  if (!["issued", "checked_in"].includes(item.status)) {
    throw new Error(`Cannot refund item with status: ${item.status}`)
  }

  const { data: order } = await admin
    .from("orders")
    .select("id, org_id, currency, total_cents")
    .eq("id", item.order_id)
    .eq("org_id", orgId)
    .maybeSingle()
  if (!order) throw new Error("Order does not belong to this organization")

  // Payments are readable by the buyer only (RLS), and a refund row's own policies
  // look at the payment, so an organiser's session sees neither. Access was
  // checked above; the payment and refund rows go through the server client.
  const { data: payment } = await admin
    .from("payments")
    .select("id, provider, amount_cents, currency")
    .eq("order_id", order.id)
    .eq("status", "succeeded")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!payment) throw new Error("No successful payment found for this order")

  const { data: existingRefunds } = await admin
    .from("refunds")
    .select("amount_cents, status")
    .eq("payment_id", payment.id)
    .in("status", ["requested", "processing", "processed"])

  const alreadyRequested = (existingRefunds ?? []).reduce(
    (sum, refund) => sum + Math.max(0, refund.amount_cents ?? 0),
    0,
  )
  const remainingRefundable = Math.max(0, (payment.amount_cents ?? 0) - alreadyRequested)
  if (amountCents > remainingRefundable) {
    throw new Error(
      `Refund exceeds the remaining refundable amount of ${payment.currency ?? order.currency} ${(remainingRefundable / 100).toFixed(2)}`,
    )
  }

  const itemFaceValue = Number((item.ticket_types as any)?.price_cents ?? 0)
  if (itemFaceValue > 0 && amountCents > itemFaceValue) {
    throw new Error(`Refund cannot exceed this ticket's face value of ${(itemFaceValue / 100).toFixed(2)}`)
  }

  const currency = payment.currency ?? order.currency ?? "SZL"
  const { data: refund, error } = await admin
    .from("refunds")
    .insert({
      payment_id: payment.id,
      amount_cents: amountCents,
      currency,
      type: amountCents === payment.amount_cents ? "full" : "partial",
      status: "requested",
      initiated_by: userId,
      provider_payload: {
        source: "organizer",
        payment_provider: payment.provider,
        reason: normalizedReason,
        items: [
          {
            order_item_id: orderItemId,
            amount_cents: amountCents,
            currency,
          },
        ],
      },
    })
    .select("id")
    .single()
  if (error) throw new Error(error.message)

  const { error: auditError } = await supabase.from("audit_log").insert({
    org_id: orgId,
    actor_id: userId,
    table_name: "refunds",
    record_id: refund.id,
    action: "other",
    changes: {
      event_type: "refund_requested",
      refund_id: refund.id,
      order_id: order.id,
      order_item_id: orderItemId,
      amount_cents: amountCents,
      currency,
      provider: payment.provider,
      reason: normalizedReason,
    },
  })
  if (auditError) throw new Error(`Refund created but audit logging failed: ${auditError.message}`)

  let provider: Awaited<ReturnType<typeof initiateRefund>>
  try {
    provider = await initiateRefund(refund.id)
  } catch (error) {
    return holdRefundForReview(supabase, { orgId, eventId, userId, refundId: refund.id, orderId: order.id, error })
  }

  await supabase.from("audit_log").insert({
    org_id: orgId,
    actor_id: userId,
    table_name: "refunds",
    record_id: refund.id,
    action: "other",
    changes: {
      event_type: "refund_submission_started",
      refund_id: refund.id,
      order_id: order.id,
      event_id: eventId,
      provider: provider.provider,
      provider_mode: provider.mode,
      requires_manual_completion: provider.requiresManualCompletion ?? false,
    },
  })

  revalidatePath(`/orgs/${orgId}/events/${eventId}/orders/${order.id}`)
  revalidatePath(`/orgs/${orgId}/finance`)
  return { ok: true as const, refundId: refund.id, provider }
}

export async function approveRefundAction(orgId: string, eventId: string, refundId: string) {
  return reportRefundProblem(() => approveOrganizerRefund(orgId, eventId, refundId))
}

async function approveOrganizerRefund(orgId: string, eventId: string, refundId: string) {
  const { supabase, userId } = await requireEventSupportAccess(orgId, eventId)

  // See initiateOrganizerRefund: organisers cannot read payments or refunds directly.
  // The org and event are checked on the row below.
  const { data: refund } = await createAdminClient()
    .from("refunds")
    .select("id, payment_id, status, payments!inner(order_id, orders!inner(id, org_id, order_items!inner(ticket_types!inner(event_id))))")
    .eq("id", refundId)
    .maybeSingle()

  if (!refund) throw new Error("Refund not found")
  const payment = refund.payments as any
  const order = payment?.orders
  const items = Array.isArray(order?.order_items) ? order.order_items : []
  if (order?.org_id !== orgId || !items.some((item: any) => item?.ticket_types?.event_id === eventId)) {
    throw new Error("Refund does not belong to this event")
  }
  if (refund.status !== "requested") {
    throw new Error(`Refund cannot be approved from status: ${refund.status}`)
  }

  let provider: Awaited<ReturnType<typeof initiateRefund>>
  try {
    provider = await initiateRefund(refundId)
  } catch (error) {
    return holdRefundForReview(supabase, { orgId, eventId, userId, refundId, orderId: order.id, error })
  }

  await supabase.from("audit_log").insert({
    org_id: orgId,
    actor_id: userId,
    table_name: "refunds",
    record_id: refundId,
    action: "other",
    changes: {
      event_type: "refund_submission_started",
      refund_id: refundId,
      order_id: order.id,
      event_id: eventId,
      provider: provider.provider,
      provider_mode: provider.mode,
      requires_manual_completion: provider.requiresManualCompletion ?? false,
    },
  })

  revalidatePath(`/orgs/${orgId}/events/${eventId}/orders/${order.id}`)
  revalidatePath(`/orgs/${orgId}/finance`)
  return { ok: true as const, refundId, provider }
}

export async function revokeTicketAction(orgId: string, eventId: string, orderItemId: string) {
  // Voiding a ticket is event management, not finance (the database refuses
  // the finance role's update anyway).
  const { supabase, userId } = await requireEventSupportAccess(orgId, eventId, TICKET_REVOKE_ROLES)

  const { data: item } = await supabase
    .from("order_items")
    .select("id, order_id, status, ticket_type_id, ticket_types!inner(event_id)")
    .eq("id", orderItemId)
    .maybeSingle()

  if (!item) throw new Error("Order item not found")
  if ((item.ticket_types as any)?.event_id !== eventId) throw new Error("Order item not in this event")
  if (item.status === "revoked") throw new Error("Already revoked")
  if (item.status === "refunded") throw new Error("Refunded tickets are already invalid")

  const { error } = await supabase
    .from("order_items")
    .update({ status: "revoked", revoked_at: new Date().toISOString() })
    .eq("id", orderItemId)
  if (error) throw new Error(error.message)

  const { error: auditError } = await supabase.from("audit_log").insert({
    org_id: orgId,
    actor_id: userId,
    table_name: "order_items",
    record_id: orderItemId,
    action: "other",
    changes: {
      event_type: "ticket_revoked",
      order_id: item.order_id,
      order_item_id: orderItemId,
      event_id: eventId,
    },
  })
  if (auditError) throw new Error(`Ticket revoked but audit logging failed: ${auditError.message}`)

  revalidatePath(`/orgs/${orgId}/events/${eventId}/orders/${item.order_id}`)
  return { ok: true }
}

export async function bulkCheckIn(
  orgId: string,
  eventId: string,
  orderItemIds: string[],
): Promise<{ checkedCount: number; skippedCount: number; error?: string }> {
  if (orderItemIds.length === 0) return { checkedCount: 0, skippedCount: 0 }
  const supabase = createServerSupabaseClient()
  if (!supabase) return { checkedCount: 0, skippedCount: 0, error: "Unauthorized" }

  const { data, error } = await (supabase.rpc as any)("fn_bulk_check_in", {
    p_order_item_ids: orderItemIds,
    p_org_id: orgId,
  })
  if (error) return { checkedCount: 0, skippedCount: 0, error: error.message }

  const row = Array.isArray(data) ? data[0] : data
  revalidatePath(`/orgs/${orgId}/events/${eventId}/orders`)
  return { checkedCount: row?.checked_count ?? 0, skippedCount: row?.skipped_count ?? 0 }
}

export async function issueCompTicket(
  orgId: string,
  eventId: string,
  ticketTypeId: string,
  recipientEmail: string,
  qty: number,
  note: string,
): Promise<{ orderId?: string; error?: string }> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return { error: "Unauthorized" }

  const { data, error } = await (supabase.rpc as any)("issue_comp_ticket", {
    p_org_id: orgId,
    p_ticket_type_id: ticketTypeId,
    p_recipient_email: recipientEmail,
    p_qty: qty,
    p_note: note || null,
  })
  if (error) return { error: error.message }

  revalidatePath(`/orgs/${orgId}/events/${eventId}/orders`)
  return { orderId: data as string }
}
