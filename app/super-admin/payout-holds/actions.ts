"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import { createAdminClient } from "@/lib/supabase/admin"
import { requireAdminRole } from "@/lib/super-admin/auth"
import { dispatchBulkRefunds } from "@/lib/payouts/bulk-refund"
import {
  describeBulkRefund,
  moneyInputToCents,
  percentInputToBps,
  settlementDaysInput,
} from "@/lib/payouts/hold-policy"

/**
 * TICK-540 owner controls: promoter tiers, payout-hold overrides, no-show
 * marking and shortfall follow-up. Every write goes through a SECURITY
 * DEFINER RPC that re-checks the owner and writes the change log and audit
 * entry in the same transaction.
 */

const PAGE = "/super-admin/payout-holds"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function text(formData: FormData, key: string) {
  return formData.get(key)?.toString().trim() ?? ""
}

function required(formData: FormData, key: string, label: string) {
  const value = text(formData, key)
  if (!value) throw new Error(`${label} is required`)
  return value
}

function optionalUuid(formData: FormData, key: string, label: string) {
  const value = text(formData, key)
  if (!value) return null
  if (!UUID.test(value)) throw new Error(`${label} must be an id`)
  return value
}

function backTo(orgId: string | null, status: string, extra: Record<string, string> = {}): never {
  const params = new URLSearchParams({ status, ...extra })
  if (orgId) params.set("org", orgId)
  redirect(`${PAGE}?${params.toString()}`)
}

function refresh() {
  revalidatePath(PAGE)
  revalidatePath("/super-admin/audit")
}

export async function saveTierAction(formData: FormData) {
  const { user } = await requireAdminRole(["super_admin"])
  const key = required(formData, "key", "Tier key").toLowerCase()
  const rank = Number(required(formData, "rank", "Rank"))
  const minEvents = Number(required(formData, "min_completed_events", "Completed events"))
  if (!Number.isInteger(rank) || rank < 0) throw new Error("Rank must be a whole number, 0 or more")
  if (!Number.isInteger(minEvents) || minEvents < 0) throw new Error("Completed events must be a whole number, 0 or more")

  const admin = createAdminClient()
  const { error } = await (admin as any).rpc("admin_upsert_promoter_tier", {
    p_key: key,
    p_name: required(formData, "name", "Tier name"),
    p_rank: rank,
    p_pre_event_hold_bps: percentInputToBps(required(formData, "hold_percent", "Hold"), "Hold"),
    p_min_completed_events: minEvents,
    p_min_lifetime_net_cents: moneyInputToCents(required(formData, "min_lifetime_net", "Lifetime net"), "Lifetime net"),
    p_active: text(formData, "active") === "on",
    p_reason: required(formData, "reason", "Reason"),
    p_actor_id: user.id,
  })
  if (error) throw new Error(error.message)

  refresh()
  backTo(optionalUuid(formData, "org", "Promoter"), "tier_saved")
}

/** Promoter-wide override: a tier, a hold percentage, both, or neither (clears it). */
export async function setPromoterOverrideAction(formData: FormData) {
  const { user } = await requireAdminRole(["super_admin"])
  const orgId = optionalUuid(formData, "org", "Promoter")
  if (!orgId) throw new Error("Promoter is required")
  const clear = text(formData, "clear") === "1"
  const holdText = text(formData, "hold_percent")

  const admin = createAdminClient()
  const { error } = await (admin as any).rpc("admin_set_payout_hold_override", {
    p_org_id: orgId,
    p_event_id: null,
    p_tier_id: clear ? null : optionalUuid(formData, "tier_id", "Tier"),
    p_hold_bps: clear || !holdText ? null : percentInputToBps(holdText, "Hold"),
    p_reason: required(formData, "reason", "Reason"),
    p_actor_id: user.id,
  })
  if (error) throw new Error(error.message)

  refresh()
  revalidatePath(`/orgs/${orgId}/finance`)
  backTo(orgId, clear ? "override_cleared" : "override_saved")
}

/** Single-event override: a hold percentage, or clear it. */
export async function setEventOverrideAction(formData: FormData) {
  const { user } = await requireAdminRole(["super_admin"])
  const orgId = optionalUuid(formData, "org", "Promoter")
  const eventId = optionalUuid(formData, "event_id", "Event")
  if (!eventId) throw new Error("Event is required")
  const clear = text(formData, "clear") === "1"

  const admin = createAdminClient()
  const { error } = await (admin as any).rpc("admin_set_payout_hold_override", {
    p_org_id: orgId,
    p_event_id: eventId,
    p_tier_id: null,
    p_hold_bps: clear ? null : percentInputToBps(required(formData, "hold_percent", "Hold"), "Hold"),
    p_reason: required(formData, "reason", "Reason"),
    p_actor_id: user.id,
  })
  if (error) throw new Error(error.message)

  refresh()
  if (orgId) revalidatePath(`/orgs/${orgId}/finance`)
  backTo(orgId, clear ? "event_override_cleared" : "event_override_saved")
}

export async function markNoShowAction(formData: FormData) {
  const { user } = await requireAdminRole(["super_admin"])
  const orgId = optionalUuid(formData, "org", "Promoter")
  const eventId = optionalUuid(formData, "event_id", "Event")
  if (!eventId) throw new Error("Event is required")

  const admin = createAdminClient()
  const { error } = await (admin as any).rpc("admin_mark_event_no_show", {
    p_event_id: eventId,
    p_reason: required(formData, "reason", "Reason"),
    p_actor_id: user.id,
  })
  if (error) throw new Error(error.message)

  refresh()
  backTo(orgId, "no_show_marked")
}

export async function resolveShortfallAction(formData: FormData) {
  const { user } = await requireAdminRole(["super_admin"])
  const shortfallId = optionalUuid(formData, "shortfall_id", "Shortfall")
  if (!shortfallId) throw new Error("Shortfall is required")
  const status = required(formData, "status", "Status")
  if (!["recovered", "written_off", "cancelled", "open"].includes(status)) throw new Error("Invalid status")

  const admin = createAdminClient()
  const { error } = await (admin as any).rpc("admin_resolve_payout_shortfall", {
    p_shortfall_id: shortfallId,
    p_status: status,
    p_note: required(formData, "note", "Note"),
    p_actor_id: user.id,
  })
  if (error) throw new Error(error.message)

  refresh()
  backTo(optionalUuid(formData, "org", "Promoter"), "shortfall_updated")
}

/** Owner answer 4: shorten or lengthen the 4-day settlement wait for one organiser, or clear it. */
export async function setSettlementWaitAction(formData: FormData) {
  const { user } = await requireAdminRole(["super_admin"])
  const orgId = optionalUuid(formData, "org", "Promoter")
  if (!orgId) throw new Error("Promoter is required")
  const clear = text(formData, "clear") === "1"

  const admin = createAdminClient()
  const { error } = await (admin as any).rpc("admin_set_settlement_wait_override", {
    p_org_id: orgId,
    p_settlement_hold_days: clear ? null : settlementDaysInput(required(formData, "days", "Settlement wait")),
    p_reason: required(formData, "reason", "Reason"),
    p_actor_id: user.id,
  })
  if (error) throw new Error(error.message)

  refresh()
  revalidatePath(`/orgs/${orgId}/finance`)
  revalidatePath("/super-admin/payouts")
  backTo(orgId, clear ? "settlement_cleared" : "settlement_saved")
}

/**
 * Owner answer 5: refund every paid order of a cancelled event at the full
 * ticket price. The database prepares the refunds; each one then goes
 * through initiateRefund, i.e. the same held-money check as any refund. A
 * refund that fails it is not sent and its shortfall is listed on this page.
 */
export async function bulkRefundCancelledEventAction(formData: FormData) {
  const { user } = await requireAdminRole(["super_admin"])
  const orgId = optionalUuid(formData, "org", "Promoter")
  const eventId = optionalUuid(formData, "event_id", "Event")
  if (!eventId) throw new Error("Event is required")
  if (text(formData, "confirm") !== "refund") throw new Error('Type "refund" to confirm')

  const admin = createAdminClient()
  const { data, error } = await (admin as any).rpc("admin_prepare_event_bulk_refunds", {
    p_event_id: eventId,
    p_reason: required(formData, "reason", "Reason"),
    p_actor_id: user.id,
  })
  if (error) throw new Error(error.message)

  const refundIds = Array.isArray(data?.refund_ids) ? (data.refund_ids as string[]) : []
  const outcome = await dispatchBulkRefunds(refundIds)

  refresh()
  if (orgId) revalidatePath(`/orgs/${orgId}/finance`)
  backTo(orgId, "bulk_refund_done", {
    bulk: describeBulkRefund(outcome),
    skipped: String(Number(data?.skipped ?? 0)),
  })
}
