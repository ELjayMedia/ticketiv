import "server-only"
import { createServerSupabaseClient } from "@/lib/supabase-server"

export interface WaitlistCheckoutPaymentStatus {
  paymentId: string
  orderId: string
  status: string
  provider: string
  amountCents: number
  currency: string
  isSucceeded: boolean
  /** The paid order has been settled, so the ticket is in the buyer's account. */
  isCompleted: boolean
}

export async function getWaitlistCheckoutPaymentStatus(paymentId: string | null): Promise<WaitlistCheckoutPaymentStatus | null> {
  if (!paymentId) return null

  const supabase = createServerSupabaseClient()
  if (!supabase) return null

  const { data, error } = await supabase
    .from("payments")
    .select("id, order_id, provider, amount_cents, currency, status, payload, orders(status)")
    .eq("id", paymentId)
    .maybeSingle()

  if (error) {
    console.error("[waitlist-checkout] payment status:", error)
    return null
  }

  if (!data || (data.payload as { kind?: string } | null)?.kind !== "waitlist_checkout") return null

  return {
    paymentId: data.id,
    orderId: data.order_id,
    status: data.status ?? "pending",
    provider: data.provider ?? "manual",
    amountCents: data.amount_cents ?? 0,
    currency: data.currency ?? "SZL",
    isSucceeded: data.status === "succeeded",
    isCompleted: data.status === "succeeded" && (data.orders as { status?: string } | null)?.status === "paid",
  }
}
