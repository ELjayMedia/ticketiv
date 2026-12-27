import * as Sentry from "@sentry/nextjs"

/**
 * TICK-546: fn_complete_order_payment issues nothing, and closes the order,
 * when money arrives after the checkout hold ran out and the show has no room
 * left. The payment is then listed in payment_refund_reviews.
 */
export async function isHeldForRefund(
  supabase: { from: (table: string) => any },
  orderId: string,
  issuedItemCount: number,
): Promise<boolean> {
  if (issuedItemCount > 0) return false
  const { data } = await supabase.from("orders").select("status").eq("id", orderId).maybeSingle()
  return data?.status === "failed"
}

export function reportPaymentHeldForRefund(detail: { orderId: string; paymentId: string | null; provider: string }) {
  console.error("[payments] payment arrived for a sold-out show; held for refund", detail)
  Sentry.captureMessage("Payment held for refund: show sold out before it arrived", {
    level: "error",
    tags: { area: "payment-completion", provider: detail.provider, reason: "sold_out_after_hold" },
    extra: detail,
  })
}

export function isSoldOutBeforePaymentError(error: { message?: string | null } | null | undefined) {
  return Boolean(error?.message?.includes("sold_out_before_payment"))
}

export const SOLD_OUT_BEFORE_PAYMENT_MESSAGE =
  "This show sold out while you were checking out, so we haven't asked you for payment."
