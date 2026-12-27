"use server"

import { revalidatePath } from "next/cache"

import { requireEventManager } from "@/lib/organizer/access"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { parsePromoCodeInput, promoRpcErrorCopy, type PromoCodeInput } from "@/lib/promo-codes/organizer"

type Result = { ok: true } | { ok: false; error: string }

/** TICK-569 — add (ruleId null) or edit a promo code; all writes go through the SECURITY DEFINER RPC. */
export async function savePromoCodeAction(
  orgId: string,
  eventId: string,
  ruleId: string | null,
  input: PromoCodeInput,
): Promise<Result> {
  await requireEventManager(orgId, eventId)
  const parsed = parsePromoCodeInput(input)
  if (!parsed.ok) return parsed

  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, error: "Please sign in again." }

  const v = parsed.value
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any).rpc("fn_org_save_promo_code", {
    p_org_id: orgId,
    p_event_id: eventId,
    p_rule_id: ruleId,
    p_code: v.code,
    p_discount_type: v.discountType,
    p_value: v.value,
    p_starts_at: v.startsAt,
    p_ends_at: v.endsAt,
    p_max_redemptions: v.maxRedemptions,
    p_per_user_limit: v.perUserLimit,
  })
  if (error) return { ok: false, error: promoRpcErrorCopy(error.message) }

  revalidatePath(`/orgs/${orgId}/events/${eventId}/promo-codes`)
  return { ok: true }
}

export async function setPromoCodeActiveAction(
  orgId: string,
  eventId: string,
  ruleId: string,
  active: boolean,
): Promise<Result> {
  await requireEventManager(orgId, eventId)
  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, error: "Please sign in again." }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase as any).rpc("fn_org_set_promo_code_active", {
    p_org_id: orgId,
    p_rule_id: ruleId,
    p_active: active,
  })
  if (error) return { ok: false, error: promoRpcErrorCopy(error.message) }

  revalidatePath(`/orgs/${orgId}/events/${eventId}/promo-codes`)
  return { ok: true }
}
