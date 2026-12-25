"use server"

import { revalidatePath } from "next/cache"

import { finishAccountMerge } from "@/lib/accounts/merge"
import { adminForAction } from "@/lib/super-admin/auth"
import { isUuid, type ConsoleActionResult } from "@/lib/super-admin/console"
import { createAdminClient } from "@/lib/supabase/admin"

const fail = (message: string): ConsoleActionResult => ({ status: "error", message })

/**
 * Approve or reject a request to merge two accounts. Approval moves the data
 * in the database (fn_admin_decide_account_merge → fn_merge_user_accounts,
 * audit row included), then finishAccountMerge closes the old account and
 * moves its email or cellphone over.
 */
export async function reviewAccountMergeAction(_prev: ConsoleActionResult, formData: FormData): Promise<ConsoleActionResult> {
  const context = await adminForAction("review_account_merge")
  if (!context) return fail("Only the owner or support can review account merges.")

  const requestId = String(formData.get("requestId") ?? "")
  const intent = String(formData.get("intent") ?? "")
  const note = String(formData.get("note") ?? "").trim()
  if (!isUuid(requestId)) return fail("That request no longer exists.")

  if (intent === "finish") {
    const res = await finishAccountMerge(requestId)
    revalidatePath("/super-admin/account-merges")
    return res.ok ? { status: "done", message: res.message } : fail(res.message)
  }

  if (intent !== "approve" && intent !== "reject") return fail("Choose what to do with the request.")
  if (intent === "reject" && note.length < 5) return fail("Say why you're rejecting it. The person sees this.")
  if (note.length > 2000) return fail("Keep the note under 2,000 characters.")

   
  const { error } = await (createAdminClient().rpc as any)("fn_admin_decide_account_merge", {
    p_request_id: requestId,
    p_admin_id: context.user.id,
    p_approve: intent === "approve",
    p_note: note || null,
  })
  if (error) {
    const message = String(error.message)
    if (message.includes("merge_request_not_pending")) return fail("Someone already decided this request.")
    if (message.includes("not_allowed")) return fail("Only the owner or support can review account merges.")
    console.error("[admin/account-merges] decide failed", message)
    return fail("Couldn't save the decision. Nothing was changed.")
  }

  revalidatePath("/super-admin/account-merges")
  if (intent === "reject") return { status: "done", message: "Rejected. The person sees your note on their merge page." }

  const finished = await finishAccountMerge(requestId)
  revalidatePath("/super-admin/account-merges")
  return finished.ok ? { status: "done", message: finished.message } : fail(finished.message)
}
