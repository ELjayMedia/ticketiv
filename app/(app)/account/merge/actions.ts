"use server"

import { revalidatePath } from "next/cache"

import { removeDocuments, uploadedDocumentExists, verifyOtherAccount } from "@/lib/accounts/merge"
import { DOCUMENT_TYPES, type DocumentType } from "@/lib/accounts/merge-shared"
import { rateLimit } from "@/lib/rate-limit"
import { createAdminClient } from "@/lib/supabase/admin"
import { createServerSupabaseClient } from "@/lib/supabase-server"

export interface MergeActionResult {
  ok: boolean
  error?: string
}

export interface MergeRequestInput {
  identifier: string
  password: string
  documentType: string
  idDocumentPath: string
  selfiePath: string
  consent: boolean
}

const RPC_ERRORS: Record<string, string> = {
  same_account: "That's the account you're signed in to. Enter the details of your other account.",
  account_not_eligible: "That account can't be merged.",
  admin_account: "Staff accounts can't be merged here. Contact support.",
  document_path_invalid: "Upload your documents again.",
  merge_request_open: "There's already a merge request open for one of these accounts.",
}

export async function submitAccountMergeRequestAction(input: MergeRequestInput): Promise<MergeActionResult> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, error: "Not available" }
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user || user.is_anonymous) return { ok: false, error: "Sign in first." }

  const uploads = [input.idDocumentPath, input.selfiePath]
  const fail = async (error: string): Promise<MergeActionResult> => {
    await removeDocuments(uploads.filter((p) => p?.startsWith(`${user.id}/`)))
    return { ok: false, error }
  }

  if (!input.consent) return fail("Tick the box to agree to the ID check.")
  if (!DOCUMENT_TYPES.includes(input.documentType as DocumentType)) return fail("Choose the type of ID.")
  if (!input.password) return fail("Enter the password for your other account.")

  const limited = await rateLimit("account:merge", user.id, 5, 60 * 60)
  if (!limited.allowed) return fail("Too many attempts. Try again in an hour.")

  const [idOk, selfieOk] = await Promise.all([
    uploadedDocumentExists(user.id, input.idDocumentPath),
    uploadedDocumentExists(user.id, input.selfiePath),
  ])
  if (!idOk || !selfieOk) return fail("Upload a photo of your ID and a selfie.")

  const other = await verifyOtherAccount(input.identifier, input.password)
  if (!other.ok) {
    return fail(
      other.reason === "invalid_identifier"
        ? "Enter the email or cellphone number of your other account."
        : "That email, cellphone number or password is incorrect.",
    )
  }

  const admin = createAdminClient()
   
  const { error } = await (admin.rpc as any)("fn_create_account_merge_request", {
    p_requester_id: user.id,
    p_source_user_id: other.userId,
    p_source_identifier_masked: other.masked,
    p_document_type: input.documentType,
    p_id_document_path: input.idDocumentPath,
    p_selfie_path: input.selfiePath,
  })
  if (error) {
    const code = Object.keys(RPC_ERRORS).find((key) => error.message?.includes(key))
    if (!code) console.error("[account-merge] create request failed", error.message)
    return fail(code ? RPC_ERRORS[code] : "We couldn't send your request. Try again.")
  }

  revalidatePath("/account/merge")
  return { ok: true }
}

export async function cancelAccountMergeRequestAction(requestId: string): Promise<MergeActionResult> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return { ok: false, error: "Not available" }
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Sign in first." }

   
  const { data: row } = await (supabase.from as any)("account_merge_requests")
    .select("id, id_document_path, selfie_path")
    .eq("id", requestId)
    .maybeSingle()
   
  const { error } = await (supabase.rpc as any)("fn_cancel_my_account_merge_request", { p_request_id: requestId })
  if (error) return { ok: false, error: "This request can no longer be cancelled." }

  const docs = row as { id_document_path: string; selfie_path: string } | null
  if (docs) {
    await removeDocuments([docs.id_document_path, docs.selfie_path])
     
    await (createAdminClient().rpc as any)("fn_mark_account_merge_documents_deleted", { p_request_id: requestId })
  }
  revalidatePath("/account/merge")
  return { ok: true }
}
