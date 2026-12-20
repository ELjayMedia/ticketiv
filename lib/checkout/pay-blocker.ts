import { BUYER_CONTACT_BLOCKER, checkBuyerContact } from "@/lib/checkout/contact"

/**
 * The one thing stopping the buyer from paying, in words for the pay button.
 * Null when nothing is: the button then shows its normal label. Checkout
 * screens show this instead of a silently greyed-out button.
 */
export function checkoutPayBlocker({
  buyerEmail,
  buyerPhone = "",
  emailRequired = false,
  phoneDelivery = true,
  holdRemaining,
  lineCount,
}: {
  buyerEmail: string
  buyerPhone?: string
  /** The selected payment method needs an email (card via Paystack). */
  emailRequired?: boolean
  /** WhatsApp or SMS delivery is configured, so a phone alone is enough. */
  phoneDelivery?: boolean
  holdRemaining: number
  lineCount: number
}): string | null {
  if (lineCount === 0) return "Choose tickets"
  if (holdRemaining <= 0) return "Hold expired"
  const contact = checkBuyerContact({ email: buyerEmail, phone: buyerPhone, emailRequired, phoneDelivery })
  return contact.ok ? null : BUYER_CONTACT_BLOCKER[contact.reason]
}
