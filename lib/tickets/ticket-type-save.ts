import { licensedCapacityMessage } from "@/lib/events/licensed-capacity"

/**
 * TICK-575: a ticket type, its online channel and the audit row are saved (or
 * deleted) together by public.fn_save_ticket_type / fn_delete_ticket_type, in
 * one transaction. This turns their refusals into an HTTP status and words an
 * organiser can act on. Whatever the error, nothing was changed.
 */

interface DbError {
  code?: string | null
  message?: string | null
  details?: string | null
  hint?: string | null
}

export const TICKET_TYPE_HAS_TICKETS_MESSAGE =
  "This ticket type already has issued tickets. Hide or pause sales instead of deleting it."

export function ticketTypeSaveError(error: DbError): { status: number; message: string } {
  const message = error.message ?? ""
  const capacity = licensedCapacityMessage(error)
  if (capacity) return { status: 409, message: capacity }
  if (message.includes("ticket_type_has_tickets")) return { status: 409, message: TICKET_TYPE_HAS_TICKETS_MESSAGE }
  if (message.includes("ticket_type_not_found")) return { status: 404, message: "Ticket type not found" }
  if (message.includes("event_not_found")) return { status: 404, message: "Event not found" }
  // Still referenced elsewhere (for example a hold or a promo code).
  if (error.code === "23503") {
    return { status: 409, message: "This ticket type is still in use, so it can't be deleted. Hide or pause sales instead." }
  }
  // The caller's values: check constraints, bad numbers, refused fields.
  if (error.code === "23514" || error.code === "23502" || error.code === "22023" || error.code === "22P02" || error.code === "22003") {
    return { status: 400, message: message || "Check the ticket details and try again." }
  }
  return { status: 500, message: "The ticket type could not be saved. Nothing was changed; please try again." }
}
