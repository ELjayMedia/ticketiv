import "server-only"

import { isSmsConfigured } from "@/lib/notifications/channels/sms"
import { isWhatsAppConfigured } from "@/lib/notifications/channels/whatsapp"

/**
 * True when tickets can actually reach a cellphone (WhatsApp or SMS is
 * configured). Checkout only accepts a phone instead of an email when this
 * holds, so nobody pays and then receives nothing.
 */
export async function isPhoneTicketDeliveryAvailable(): Promise<boolean> {
  try {
    const [whatsapp, sms] = await Promise.all([isWhatsAppConfigured(), isSmsConfigured()])
    return whatsapp || sms
  } catch {
    return false
  }
}
