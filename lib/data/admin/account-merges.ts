import "server-only"

import { authPhoneToE164 } from "@/lib/auth/identifier"
import { IDENTITY_BUCKET, type DocumentType } from "@/lib/accounts/merge-shared"
import { createAdminClient } from "@/lib/supabase/admin"

/** fn_merge_user_accounts: per "table.column", rows moved / duplicates dropped / left behind. */
export type MergeSummary = Record<string, { moved: number; duplicates_removed: number; left: number }>

export type AccountMergeFilter = "open" | "closed"
export type AccountMergeStatus = "pending" | "approved" | "merged" | "rejected" | "cancelled"

export interface MergeAccountSummary {
  id: string
  email: string | null
  phone: string | null
  name: string | null
  handle: string | null
  createdAt: string | null
  lastSignInAt: string | null
  orderCount: number
}

export interface AccountMergeRequest {
  id: string
  status: AccountMergeStatus
  documentType: DocumentType
  idDocumentPath: string
  selfiePath: string
  sourceMasked: string
  submittedAt: string
  decidedAt: string | null
  decisionNote: string | null
  mergedAt: string | null
  mergeSummary: MergeSummary | null
  documentsDeletedAt: string | null
}

type Row = {
  id: string
  status: AccountMergeStatus
  document_type: DocumentType
  id_document_path: string
  selfie_path: string
  source_identifier_masked: string
  submitted_at: string
  decided_at: string | null
  decision_note: string | null
  merged_at: string | null
  merge_summary: MergeSummary | null
  documents_deleted_at: string | null
  requester_id: string
  source_user_id: string
}

export async function listAccountMergeRequests(
  filter: AccountMergeFilter,
): Promise<Array<AccountMergeRequest & { requesterId: string; sourceUserId: string }>> {
  const admin = createAdminClient()
   
  const query = (admin.from as any)("account_merge_requests")
    .select(
      "id, status, document_type, id_document_path, selfie_path, source_identifier_masked, submitted_at, decided_at, decision_note, merged_at, merge_summary, documents_deleted_at, requester_id, source_user_id",
    )
    .in("status", filter === "open" ? ["pending", "approved"] : ["merged", "rejected", "cancelled"])
    .order("submitted_at", { ascending: filter === "open" })
    .limit(100)
  const { data, error } = await query
  if (error) {
    console.error("[admin/account-merges] list failed", error.message)
    return []
  }
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id,
    status: r.status,
    documentType: r.document_type,
    idDocumentPath: r.id_document_path,
    selfiePath: r.selfie_path,
    sourceMasked: r.source_identifier_masked,
    submittedAt: r.submitted_at,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    mergedAt: r.merged_at,
    mergeSummary: r.merge_summary,
    documentsDeletedAt: r.documents_deleted_at,
    requesterId: r.requester_id,
    sourceUserId: r.source_user_id,
  }))
}

export async function pendingAccountMergeCount(): Promise<number> {
   
  const { count } = await (createAdminClient().from as any)("account_merge_requests")
    .select("id", { count: "exact", head: true })
    .in("status", ["pending", "approved"])
  return count ?? 0
}

/** Both sides of a request, for the reviewer to compare. */
export async function getMergeAccountSummary(userId: string): Promise<MergeAccountSummary> {
  const admin = createAdminClient()
  const [{ data: auth }, { data: profile }, { data: handle }, orders] = await Promise.all([
    admin.auth.admin.getUserById(userId),
    admin.from("profiles").select("display_name, name, surname").eq("user_id", userId).maybeSingle(),
     
    (admin.from as any)("user_handles").select("handle").eq("user_id", userId).maybeSingle(),
    admin.from("orders").select("id", { count: "exact", head: true }).eq("buyer_id", userId),
  ])
  const p = profile as { display_name?: string | null; name?: string | null; surname?: string | null } | null
  const fullName = [p?.name, p?.surname].filter(Boolean).join(" ")
  return {
    id: userId,
    email: auth.user?.email ?? null,
    phone: authPhoneToE164(auth.user?.phone),
    name: p?.display_name || fullName || null,
    handle: (handle as { handle?: string } | null)?.handle ?? null,
    createdAt: auth.user?.created_at ?? null,
    lastSignInAt: auth.user?.last_sign_in_at ?? null,
    orderCount: orders.count ?? 0,
  }
}

/** Five-minute links to the ID and selfie; never stored or sent anywhere else. */
export async function signedDocumentUrls(paths: string[]): Promise<Record<string, string>> {
  const { data } = await createAdminClient().storage.from(IDENTITY_BUCKET).createSignedUrls(paths, 300)
  const out: Record<string, string> = {}
  for (const item of data ?? []) if (item.path && item.signedUrl) out[item.path] = item.signedUrl
  return out
}
