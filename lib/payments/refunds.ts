import "server-only"

import { initiateMomoRefund, reconcileMomoRefund } from "@/lib/payments/momo-refunds"
import { initiatePaystackRefund, reconcilePaystackRefund } from "@/lib/payments/paystack-refunds"
import {
  parseRefundFundingCheck,
  RefundFundingShortfallError,
  type RefundFundingCheck,
} from "@/lib/payments/refund-funding"
import { isCheckoutProvider, type CheckoutPaymentProvider } from "@/lib/payments/providers/catalog"
import { createAdminClient } from "@/lib/supabase/admin"
import type { Json } from "@/types/database"

export type RefundProviderMode = "automatic" | "manual"

export type RefundDispatchResult = {
  ok: true
  refundId: string
  provider: string
  mode: RefundProviderMode
  status: string
  requiresManualCompletion?: boolean
  providerRef?: string | null
  alreadySubmitted?: boolean
  alreadyFinal?: boolean
  needsReconciliation?: boolean
  result?: unknown
  funding?: RefundFundingCheck
}

export type InitiateRefundOptions = {
  /**
   * The owner's user id when they explicitly release a refund that the
   * promoter's held funds do not cover (TICK-540). Recorded on the shortfall;
   * the database ignores it unless the user is an active super admin.
   */
  ownerReleaseBy?: string | null
}

type RefundAdapterResult = { status: string } & Record<string, unknown>

interface RefundAdapter {
  initiate(refundId: string): Promise<RefundAdapterResult>
  reconcile(refundId: string): Promise<RefundAdapterResult>
}

type RefundContext = {
  id: string
  payment_id: string
  status: string
  provider_ref: string | null
  provider_payload: Json | null
  provider: string
}

function objectPayload(value: Json | null | undefined): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}
}

async function loadRefundContext(refundId: string): Promise<RefundContext> {
  const admin = createAdminClient()
  const { data: refund, error: refundError } = await admin
    .from("refunds")
    .select("id, payment_id, status, provider_ref, provider_payload")
    .eq("id", refundId)
    .maybeSingle()

  if (refundError) throw new Error(`Unable to load refund: ${refundError.message}`)
  if (!refund) throw new Error("Refund not found")

  const { data: payment, error: paymentError } = await admin
    .from("payments")
    .select("provider")
    .eq("id", refund.payment_id)
    .maybeSingle()

  if (paymentError) throw new Error(`Unable to load refund payment provider: ${paymentError.message}`)
  if (!payment?.provider) throw new Error("Refund payment provider is missing")

  return {
    id: refund.id,
    payment_id: refund.payment_id,
    status: refund.status,
    provider_ref: refund.provider_ref,
    provider_payload: refund.provider_payload,
    provider: String(payment.provider).toLowerCase(),
  }
}

async function claimManualRefund(context: RefundContext): Promise<RefundDispatchResult> {
  if (context.status === "processed") {
    return {
      ok: true,
      refundId: context.id,
      provider: context.provider,
      mode: "manual",
      status: context.status,
      providerRef: context.provider_ref,
      alreadyFinal: true,
    }
  }

  if (context.status === "processing") {
    return {
      ok: true,
      refundId: context.id,
      provider: context.provider,
      mode: "manual",
      status: context.status,
      providerRef: context.provider_ref,
      alreadySubmitted: true,
      requiresManualCompletion: true,
    }
  }

  if (context.status !== "requested") {
    throw new Error(`Refund cannot be approved from status: ${context.status}`)
  }

  const admin = createAdminClient()
  const previous = objectPayload(context.provider_payload)
  const manualPayload = {
    ...previous,
    manual_refund: {
      ...objectPayload(previous.manual_refund as Json | null | undefined),
      required: true,
      provider: context.provider,
      approved_at: new Date().toISOString(),
      instructions: "Complete the monetary refund with the provider, then record the provider reference in Ticketiv.",
    },
  }

  const { data: claimed, error } = await admin
    .from("refunds")
    .update({ status: "processing", provider_payload: manualPayload })
    .eq("id", context.id)
    .eq("status", "requested")
    .select("id, status, provider_ref")
    .maybeSingle()

  if (error) throw new Error(`Unable to approve manual refund: ${error.message}`)
  if (!claimed) {
    const raced = await loadRefundContext(context.id)
    if (raced.status === "processing" || raced.status === "processed") {
      return {
        ok: true,
        refundId: raced.id,
        provider: raced.provider,
        mode: "manual",
        status: raced.status,
        providerRef: raced.provider_ref,
        alreadySubmitted: true,
        alreadyFinal: raced.status === "processed",
        requiresManualCompletion: raced.status === "processing",
      }
    }
    throw new Error(`Refund cannot be approved from status: ${raced.status}`)
  }

  return {
    ok: true,
    refundId: context.id,
    provider: context.provider,
    mode: "manual",
    status: claimed.status,
    providerRef: claimed.provider_ref,
    requiresManualCompletion: true,
  }
}

/**
 * Refund adapters for providers whose refunds are automatic in the provider
 * catalog. A provider without one (DeltaPay today) is refunded by staff: the
 * dispatcher claims the refund and marks it for manual completion. The catalog
 * consistency test checks this map against `refunds: "automatic"`.
 */
export const REFUND_ADAPTERS: Partial<Record<CheckoutPaymentProvider, RefundAdapter>> = {
  paystack: { initiate: initiatePaystackRefund, reconcile: reconcilePaystackRefund },
  momo: { initiate: initiateMomoRefund, reconcile: reconcileMomoRefund },
}

function refundAdapterFor(provider: string): RefundAdapter | null {
  return isCheckoutProvider(provider) ? REFUND_ADAPTERS[provider] ?? null : null
}

/**
 * TICK-540: before a requested refund leaves Ticketiv, check that the
 * promoter's held funds cover it (and that it is within face value). A
 * shortfall is recorded for the owner and the refund is not sent.
 */
export async function checkRefundFunding(
  refundId: string,
  options: InitiateRefundOptions = {},
): Promise<RefundFundingCheck> {
  const admin = createAdminClient()
  const { data, error } = await (admin as any).rpc("fn_refund_funding_check", {
    p_refund_id: refundId,
    p_owner_release_by: options.ownerReleaseBy ?? null,
  })
  if (error) {
    const message = String(error.message ?? "")
    if (message.includes("refund_exceeds_face_value")) {
      throw new Error("Refund is more than the ticket's face value. The Ticketiv fee is non-refundable.")
    }
    throw new Error(`Unable to check refund funding: ${message}`)
  }
  return parseRefundFundingCheck(data)
}

/** Submit an approved refund through the adapter that owns the payment. */
export async function initiateRefund(
  refundId: string,
  options: InitiateRefundOptions = {},
): Promise<RefundDispatchResult> {
  const context = await loadRefundContext(refundId)
  const adapter = refundAdapterFor(context.provider)

  // Only a refund that has not been sent yet is checked; adapters stay
  // idempotent for refunds already submitted or final.
  let funding: RefundFundingCheck | undefined
  if (context.status === "requested") {
    funding = await checkRefundFunding(refundId, options)
    if (!funding.ok) throw new RefundFundingShortfallError(funding)
  }

  if (adapter) {
    const result = await adapter.initiate(refundId)
    return {
      ...result,
      ok: true,
      refundId,
      provider: context.provider,
      mode: "automatic",
      funding,
    }
  }

  return { ...(await claimManualRefund(context)), funding }
}

/** Reconcile a refund through the adapter that owns its provider state. */
export async function reconcileRefund(refundId: string): Promise<RefundDispatchResult> {
  const context = await loadRefundContext(refundId)
  const adapter = refundAdapterFor(context.provider)

  if (adapter) {
    const result = await adapter.reconcile(refundId)
    return {
      ...result,
      ok: true,
      refundId,
      provider: context.provider,
      mode: "automatic",
    }
  }

  return {
    ok: true,
    refundId,
    provider: context.provider,
    mode: "manual",
    status: context.status,
    providerRef: context.provider_ref,
    requiresManualCompletion: context.status === "processing",
    alreadyFinal: context.status === "processed" || context.status === "failed",
  }
}
