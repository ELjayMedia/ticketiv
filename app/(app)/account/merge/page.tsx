import { redirect } from "next/navigation"

import { AccountMergeScreen, type MergeRequestSummary } from "@/components/quiet/screens/account/account-merge-screen"
import { authPhoneToE164, formatPhoneForDisplay } from "@/lib/auth/identifier"
import { createServerSupabaseClient } from "@/lib/supabase-server"

export const metadata = { title: "Merge accounts" }
export const dynamic = "force-dynamic"

export default async function AccountMergePage() {
  const supabase = createServerSupabaseClient()
  if (!supabase) redirect("/login?next=/account/merge")
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user || user.is_anonymous) redirect("/login?next=/account/merge")

   
  const { data } = await (supabase.from as any)("account_merge_requests")
    .select("id, status, source_identifier_masked, document_type, submitted_at, decided_at, decision_note")
    .order("submitted_at", { ascending: false })
    .limit(1)
  const latest = ((data ?? []) as MergeRequestSummary[])[0] ?? null

  const phone = authPhoneToE164(user.phone)
  return (
    <AccountMergeScreen
      userId={user.id}
      signedInAs={user.email ?? (phone ? formatPhoneForDisplay(phone) : "this account")}
      latest={latest}
    />
  )
}
