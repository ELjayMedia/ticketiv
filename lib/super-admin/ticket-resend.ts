/** Match the ticket states considered deliverable by deliverTicketsForOrder. */
const DELIVERABLE_TICKET_STATES = new Set(["issued", "checked_in", "transferred"])

export function ticketResendBlocker(orderStatus: string, items: ReadonlyArray<{ status: string }>): string | null {
  if (orderStatus === "pending" || orderStatus === "failed") {
    return "Payment hasn’t completed. There are no tickets to resend yet."
  }
  if (orderStatus !== "paid" || !items.some(({ status }) => DELIVERABLE_TICKET_STATES.has(status))) {
    return "This order has no tickets available to resend."
  }
  return null
}
