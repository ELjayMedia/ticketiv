import Link from "next/link"

import { reviewAccountMergeAction } from "@/app/super-admin/account-merges/actions"
import { AccountMergeReviewForm } from "@/components/super-admin/AccountMergeReviewForm"
import { ClaimsSwitch } from "@/components/super-admin/claims-switch"
import { Facts, Panel, Pill, when, type Tone } from "@/components/super-admin/console-ui"
import { DOCUMENT_LABEL } from "@/lib/accounts/merge-shared"
import {
  getMergeAccountSummary,
  listAccountMergeRequests,
  signedDocumentUrls,
  type AccountMergeFilter,
  type AccountMergeStatus,
  type MergeAccountSummary,
} from "@/lib/data/admin/account-merges"
import { cn } from "@/lib/cn"
import { requireAdminRole } from "@/lib/super-admin/auth"
import { canDo } from "@/lib/super-admin/console"

export const metadata = { title: "Account merges · Admin" }
export const dynamic = "force-dynamic"

const FILTERS: Array<{ key: AccountMergeFilter; label: string }> = [
  { key: "open", label: "Waiting for review" },
  { key: "closed", label: "Decided" },
]

const STATUS: Record<AccountMergeStatus, { label: string; tone: Tone }> = {
  pending: { label: "Waiting", tone: "warning" },
  approved: { label: "Approved — not finished", tone: "danger" },
  merged: { label: "Merged", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "muted" },
}

function AccountFacts({ title, account }: { title: string; account: MergeAccountSummary }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[13px] font-semibold text-ink">{title}</span>
      <Facts
        items={[
          { label: "Name", value: account.name ?? "—", sub: account.handle ? `@${account.handle}` : undefined },
          { label: "Email", value: account.email ?? "—" },
          { label: "Cellphone", value: account.phone ?? "—" },
          { label: "Orders", value: String(account.orderCount) },
          { label: "Joined", value: when(account.createdAt), sub: account.lastSignInAt ? `last in ${when(account.lastSignInAt)}` : undefined },
        ]}
      />
    </div>
  )
}

/** ID-checked merges of a person's email account and cellphone account. Support and owner only: the page shows ID images. */
export default async function AccountMergesPage({ searchParams }: { searchParams: Promise<{ r?: string; f?: string }> }) {
  const { roleTier } = await requireAdminRole(["super_admin", "support_admin"])
  const params = await searchParams
  const filter = FILTERS.find((f) => f.key === params.f)?.key ?? "open"
  const requests = await listAccountMergeRequests(filter)
  const selected = requests.find((r) => r.id === params.r) ?? requests[0] ?? null
  const canAct = canDo("review_account_merge", roleTier)

  const [keep, close, urls] = selected
    ? await Promise.all([
        getMergeAccountSummary(selected.requesterId),
        getMergeAccountSummary(selected.sourceUserId),
        selected.documentsDeletedAt || selected.status === "cancelled"
          ? Promise.resolve({} as Record<string, string>)
          : signedDocumentUrls([selected.idDocumentPath, selected.selfiePath]),
      ])
    : [null, null, {} as Record<string, string>]

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Claims</h1>
        <p className="text-[13px] text-ink-3">
          People who signed up once with an email and once with a cellphone, asking to join the two. They proved both passwords; you
          check the selfie against the ID. Images are deleted 30 days after your decision. Never download or forward them.
        </p>
      </div>

      <ClaimsSwitch active="accounts" />

      <nav className="flex flex-wrap gap-2" aria-label="Filter requests">
        {FILTERS.map((f) => (
          <Link
            key={f.key}
            href={`/super-admin/account-merges?f=${f.key}`}
            className={cn(
              "min-h-[36px] rounded-full border px-3 py-1.5 text-[13px] font-medium",
              f.key === filter ? "border-ink bg-ink text-surface" : "border-line-2 bg-surface text-ink-2 hover:bg-bg",
            )}
          >
            {f.label}
          </Link>
        ))}
      </nav>

      {requests.length === 0 || !selected || !keep || !close ? (
        <Panel>
          <p className="text-[13px] text-ink-3">Nothing here.</p>
        </Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
          <Panel title={`${requests.length} request${requests.length === 1 ? "" : "s"}`}>
            <ul className="flex flex-col divide-y divide-line">
              {requests.map((r) => (
                <li key={r.id}>
                  <Link
                    href={`/super-admin/account-merges?f=${filter}&r=${r.id}`}
                    className={cn("flex flex-col gap-0.5 px-2 py-2.5 hover:bg-bg", selected.id === r.id && "bg-bg")}
                  >
                    <span className="text-[14px] font-semibold text-ink">Merge {r.sourceMasked}</span>
                    <span className="text-[13px] text-ink-2">{DOCUMENT_LABEL[r.documentType]} · {STATUS[r.status].label}</span>
                    <span className="font-mono text-[11px] text-ink-3">{when(r.submittedAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Request" aside={<Pill tone={STATUS[selected.status].tone}>{STATUS[selected.status].label}</Pill>}>
            <div className="flex flex-col gap-5">
              <div className="grid gap-4 md:grid-cols-2">
                <AccountFacts title="Keeps (signed in when asking)" account={keep} />
                <AccountFacts title="Closes (data moves across)" account={close} />
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-[13px] font-semibold text-ink">{DOCUMENT_LABEL[selected.documentType]} and selfie</span>
                {selected.documentsDeletedAt ? (
                  <p className="text-[13px] text-ink-3">Deleted {when(selected.documentsDeletedAt)}.</p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[
                      { path: selected.idDocumentPath, label: "ID" },
                      { path: selected.selfiePath, label: "Selfie" },
                    ].map((doc) =>
                      urls[doc.path] ? (
                        doc.path.endsWith(".pdf") || doc.path.endsWith(".heic") ? (
                          <a key={doc.path} href={urls[doc.path]} target="_blank" rel="noreferrer" className="rounded-lg bg-bg px-3 py-6 text-center text-[13px] text-accent">
                            Open {doc.label} (link works for 5 minutes)
                          </a>
                        ) : (
                          // Signed, short-lived URLs: next/image would cache them.
                           
                          <img key={doc.path} src={urls[doc.path]} alt={doc.label} className="max-h-[320px] w-full rounded-lg bg-bg object-contain" />
                        )
                      ) : (
                        <p key={doc.path} className="rounded-lg bg-bg px-3 py-6 text-center text-[13px] text-ink-3">{doc.label} not available</p>
                      ),
                    )}
                  </div>
                )}
              </div>

              {selected.decidedAt ? (
                <p className="text-[13px] text-ink-2">
                  {STATUS[selected.status].label} {when(selected.decidedAt)}.{selected.decisionNote ? ` "${selected.decisionNote}"` : ""}
                  {selected.mergeSummary
                    ? ` Moved ${Object.entries(selected.mergeSummary)
                        .filter(([, n]) => n.moved > 0)
                        .map(([key, n]) => `${n.moved} ${key.replace(/^public\./, "").split(".")[0]}`)
                        .join(", ") || "no rows"}.`
                    : ""}
                </p>
              ) : null}

              {canAct && selected.status === "pending" ? (
                <AccountMergeReviewForm action={reviewAccountMergeAction} requestId={selected.id} mode="decide" />
              ) : null}
              {canAct && selected.status === "approved" ? (
                <AccountMergeReviewForm action={reviewAccountMergeAction} requestId={selected.id} mode="finish" />
              ) : null}
            </div>
          </Panel>
        </div>
      )}
    </div>
  )
}
