/**
 * Where buyers see the floating chat bubble. It is only mounted in the consumer, public and focused
 * layouts, so organiser, admin, sign-in and gate-scanning pages never load it.
 *
 * These buyer pages hide it because they end in a pay or confirm button, or are printed or shown at
 * the gate. Checkout pages have a "Need help?" link that opens the same chat.
 */
const HIDDEN_SEGMENTS = new Set([
  "checkout",
  "momo",
  "payment",
  "seating",
  "transfer",
  "refund",
  "qr",
  "print",
  "invite",
  "stop",
])

export function showsChatBubble(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean)
  if (segments.some((segment) => HIDDEN_SEGMENTS.has(segment))) return false
  // Selling one ticket ends in a confirm bar; the /resale list does not.
  return !(segments[0] === "tickets" && segments[2] === "resale")
}
