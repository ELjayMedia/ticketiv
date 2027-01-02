import { duplicateGuardMessage } from "@/lib/events/duplicates-core"

/**
 * TICK-574: an event's sessions, start and end are saved together by
 * public.fn_replace_event_schedule, in one transaction. This turns its
 * refusals into an HTTP status and words an organiser can act on. Whatever
 * the error, nothing was changed.
 */

export type ScheduleRow = { starts_at: string; ends_at: string }

interface DbError {
  code?: string | null
  message?: string | null
}

export function scheduleSaveError(error: DbError): { status: number; message: string } {
  const message = error.message ?? ""
  const duplicate = duplicateGuardMessage(error)
  if (duplicate) return { status: 409, message: duplicate }
  if (message.includes("admission_date_in_use")) {
    return {
      status: 409,
      message:
        "A day-specific ticket type is valid for a session you changed or removed. Keep that session's start and end as they were, or move those tickets to another ticket type first. Nothing was saved.",
    }
  }
  if (message.includes("event_not_found")) return { status: 404, message: "Event not found" }
  if (message.includes("schedule_date_range_invalid")) return { status: 400, message: "Each session must end after it starts. Nothing was saved." }
  if (message.includes("schedule_dates_required") || message.includes("schedule_date_invalid")) {
    return { status: 400, message: "Every session needs a valid start and end. Nothing was saved." }
  }
  // Bad times (22007/22008) and check constraints (23514) are the caller's input.
  if (error.code === "22007" || error.code === "22008" || error.code === "22023" || error.code === "23514") {
    return { status: 400, message: "Every session needs a valid start and end. Nothing was saved." }
  }
  return { status: 500, message: "The schedule could not be saved. Nothing was changed; please try again." }
}
