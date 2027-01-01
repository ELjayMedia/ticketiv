import "server-only"

import { rateFromSettingRow, type PlatformFeeRate } from "@/lib/fees/platform-fee"

/**
 * The platform fee rate in force now (public.platform_fee_settings, active
 * row), for organiser screens that preview the fee on a ticket price. Falls
 * back to no fee when the row can't be read, so a preview never invents a
 * number; the database trigger still charges the real fee on each order.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getActivePlatformFeeRate(supabase: any): Promise<PlatformFeeRate> {
  if (!supabase) return rateFromSettingRow(null)
  try {
    const { data, error } = await supabase
      .from("platform_fee_settings")
      .select("percent_bps, fixed_per_ticket_cents, min_per_ticket_cents, currency")
      .eq("active", true)
      .maybeSingle()
    if (error) return rateFromSettingRow(null)
    return rateFromSettingRow(data)
  } catch {
    return rateFromSettingRow(null)
  }
}
