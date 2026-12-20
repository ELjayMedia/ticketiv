import "server-only"

import { isSmsConfigured } from "@/lib/notifications/channels/sms"

/**
 * Cellphone sign-up needs SMS codes, which the Supabase "Send SMS" auth hook
 * (/api/auth/send-sms-hook) sends through our SMS provider. Offer it only
 * when both the provider and the hook secret are set, so nobody signs up and
 * waits for a code that can't arrive. Phone auth must also be switched on in
 * the Supabase dashboard (Auth → Providers → Phone) with the hook enabled.
 */
export async function isPhoneSignupAvailable(): Promise<boolean> {
  if (!process.env.SUPABASE_SEND_SMS_HOOK_SECRET?.trim()) return false
  try {
    return await isSmsConfigured()
  } catch {
    return false
  }
}
