import { NextResponse } from "next/server"

import { deleteDueMergeDocuments } from "@/lib/accounts/merge"
import { APP_URL } from "@/lib/env"
import { sendPendingCompanionPushes } from "@/lib/notifications/companion-push"
import { sendGuestSignupFollowups } from "@/lib/notifications/guest-followup"
import { sendPendingReminderEmails } from "@/lib/notifications/reminder-emails"
import { isAuthorizedCronRequest } from "@/lib/cron-auth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * GET /api/cron/reminder-emails — called hourly by pg_cron
 * (fn_reminder_emails_tick) with the shared CRON_SECRET. Emails the event
 * reminders the database job just wrote, once each, and pushes Event
 * Companion notifications to devices that opted in. Also sends the one guest
 * sign-up follow-up and deletes account-merge ID images that are due.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const [email, push, guestFollowup, mergeDocumentsDeleted] = await Promise.all([
    sendPendingReminderEmails(APP_URL),
    sendPendingCompanionPushes({ sinceMs: 3 * 60 * 60 * 1000 }),
    sendGuestSignupFollowups(APP_URL).catch((error) => {
      console.error("[cron] guest follow-up failed", error)
      return null
    }),
    // ID images for account merges: deleted 30 days after the decision.
    deleteDueMergeDocuments().catch((error) => {
      console.error("[cron] merge document cleanup failed", error)
      return null
    }),
  ])
  return NextResponse.json({ ok: true, email, push, guestFollowup, mergeDocumentsDeleted })
}
