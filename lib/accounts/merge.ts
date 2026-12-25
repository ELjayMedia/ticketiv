import "server-only"

import { createClient as createSupabaseClient } from "@supabase/supabase-js"

import { authPhoneToE164, parseLoginIdentifier } from "@/lib/auth/identifier"
import { getRequiredSupabasePublicConfig } from "@/lib/env-public"
import { IDENTITY_BUCKET, maskIdentifier } from "@/lib/accounts/merge-shared"
import { createAdminClient } from "@/lib/supabase/admin"

export { DOCUMENT_TYPES, type DocumentType } from "@/lib/accounts/merge-shared"

/**
 * Prove the person owns the other account: sign in to it with its password on
 * a throwaway client (nothing stored, no cookies), note its user id, then end
 * that session straight away.
 */
export async function verifyOtherAccount(
  identifierInput: string,
  password: string,
): Promise<{ ok: true; userId: string; masked: string } | { ok: false; reason: "invalid_identifier" | "wrong_credentials" }> {
  const identifier = parseLoginIdentifier(identifierInput)
  if (!identifier) return { ok: false, reason: "invalid_identifier" }
  const config = getRequiredSupabasePublicConfig()
  const client = createSupabaseClient(config.url, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  const { data, error } = await client.auth.signInWithPassword(
    identifier.kind === "email" ? { email: identifier.email, password } : { phone: identifier.phone, password },
  )
  if (error || !data.user || !data.session) return { ok: false, reason: "wrong_credentials" }
  await client.auth.signOut({ scope: "local" }).catch(() => undefined)
  return { ok: true, userId: data.user.id, masked: maskIdentifier(identifier) }
}

/** The uploaded object exists and sits in the requester's own folder. */
export async function uploadedDocumentExists(userId: string, path: string): Promise<boolean> {
  const parts = path.split("/")
  if (parts.length !== 3 || parts[0] !== userId || parts.some((p) => !p || p === "." || p === "..")) return false
  const admin = createAdminClient()
  const { data } = await admin.storage.from(IDENTITY_BUCKET).list(`${parts[0]}/${parts[1]}`, { search: parts[2] })
  return Boolean(data?.some((file) => file.name === parts[2]))
}

export async function removeDocuments(paths: string[]): Promise<void> {
  const clean = paths.filter(Boolean)
  if (clean.length === 0) return
  const { error } = await createAdminClient().storage.from(IDENTITY_BUCKET).remove(clean)
  if (error) console.error("[account-merge] document removal failed", error.message)
}

type Rpc = (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>

/**
 * The sign-in side of an approved merge, after fn_admin_decide_account_merge
 * moved the data:
 *   1. record which of the source's identifiers the requester lacks,
 *   2. close the source account (soft delete: frees its email/phone, keeps
 *      the row that history still points at, ends its sessions),
 *   3. give the requester those identifiers, already confirmed,
 *   4. mark the request merged.
 * Safe to run again if a step failed.
 */
export async function finishAccountMerge(requestId: string): Promise<{ ok: boolean; message: string }> {
  const admin = createAdminClient()
  const rpc = admin.rpc as unknown as Rpc
   
  const { data: request } = await (admin.from as any)("account_merge_requests")
    .select("id, status, requester_id, source_user_id, moved_email, moved_phone")
    .eq("id", requestId)
    .maybeSingle()
  const req = request as {
    id: string; status: string; requester_id: string; source_user_id: string
    moved_email: string | null; moved_phone: string | null
  } | null
  if (!req) return { ok: false, message: "That request no longer exists." }
  if (req.status === "merged") return { ok: true, message: "Already merged." }
  if (req.status !== "approved") return { ok: false, message: "Only approved requests can be finished." }

  const [{ data: target }, { data: source }] = await Promise.all([
    admin.auth.admin.getUserById(req.requester_id),
    admin.auth.admin.getUserById(req.source_user_id),
  ])
  if (!target.user) return { ok: false, message: "The account being kept no longer exists." }
  const sourceUser = source.user
  const sourceOpen = Boolean(sourceUser && !(sourceUser as { deleted_at?: string | null }).deleted_at)

  let movedEmail = req.moved_email
  let movedPhone = req.moved_phone
  if (sourceOpen && sourceUser && movedEmail === null && movedPhone === null) {
    movedEmail = !target.user.email && sourceUser.email && sourceUser.email_confirmed_at ? sourceUser.email : null
    movedPhone =
      !target.user.phone && sourceUser.phone && sourceUser.phone_confirmed_at ? authPhoneToE164(sourceUser.phone) : null
    const { error } = await rpc("fn_record_account_merge_identifiers", {
      p_request_id: req.id,
      p_email: movedEmail,
      p_phone: movedPhone,
    })
    if (error) return { ok: false, message: "Couldn't record the sign-in details to move. Try again." }
  }

  if (sourceOpen) {
    const { error } = await admin.auth.admin.deleteUser(req.source_user_id, true)
    if (error) {
      console.error("[account-merge] close source failed", error.message)
      return { ok: false, message: "The data moved, but the old account couldn't be closed. Try \"Finish merge\" again." }
    }
  }

  const update: { email?: string; email_confirm?: boolean; phone?: string; phone_confirm?: boolean } = {}
  if (movedEmail && !target.user.email) Object.assign(update, { email: movedEmail, email_confirm: true })
  if (movedPhone && !target.user.phone) Object.assign(update, { phone: movedPhone, phone_confirm: true })
  if (Object.keys(update).length > 0) {
    const { error } = await admin.auth.admin.updateUserById(req.requester_id, update)
    if (error) {
      console.error("[account-merge] move identifiers failed", error.message)
      return { ok: false, message: "The data moved and the old account is closed, but its sign-in details couldn't be added. Try \"Finish merge\" again." }
    }
  }

  const { error } = await rpc("fn_mark_account_merge_finished", { p_request_id: req.id })
  if (error) return { ok: false, message: "Merged, but the request couldn't be marked done. Try again." }
  return { ok: true, message: "Merged. The person can now sign in with either detail and sees everything in one account." }
}

/** Delete ID images 30 days after a decision (called from the hourly cron). */
export async function deleteDueMergeDocuments(): Promise<number> {
  const admin = createAdminClient()
  const rpc = admin.rpc as unknown as Rpc
  const { data, error } = await rpc("fn_account_merge_documents_due", { p_limit: 100 })
  if (error) {
    console.error("[account-merge] retention lookup failed", error.message)
    return 0
  }
  const due = (data ?? []) as Array<{ id: string; id_document_path: string; selfie_path: string }>
  let deleted = 0
  for (const row of due) {
    const { error: removeError } = await admin.storage.from(IDENTITY_BUCKET).remove([row.id_document_path, row.selfie_path])
    if (removeError) continue
    await rpc("fn_mark_account_merge_documents_deleted", { p_request_id: row.id })
    deleted++
  }
  return deleted
}
