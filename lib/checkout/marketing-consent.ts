import "server-only"

import { MARKETING_CONSENT_TEXT } from "@/lib/checkout/marketing-consent-text"
import { createServerSupabaseClient } from "@/lib/supabase-server"

/**
 * Record the buyer's opt-in for their own order. Runs as the buyer (guest
 * sessions included) through fn_record_marketing_consent, which takes the
 * contacts from the order. Never blocks checkout: a failure is only logged.
 */
export async function recordMarketingConsent(orderId: string, source: "checkout" | "free_claim"): Promise<void> {
  try {
    const supabase = createServerSupabaseClient()
    if (!supabase) return
    // Generated types predate this RPC.
    const { error } = await (supabase.rpc as any)("fn_record_marketing_consent", {
      p_order_id: orderId,
      p_source: source,
      p_consent_text: MARKETING_CONSENT_TEXT,
    })
    if (error) console.error("[marketing-consent] not recorded", { orderId, code: error.code })
  } catch (error) {
    console.error("[marketing-consent] not recorded", { orderId, error })
  }
}
