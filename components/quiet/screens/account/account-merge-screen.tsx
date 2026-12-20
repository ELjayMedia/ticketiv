"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { cancelAccountMergeRequestAction, submitAccountMergeRequestAction } from "@/app/(app)/account/merge/actions"
import { Button } from "@/components/quiet/ui/button"
import { Card, CardBody, CardDivider } from "@/components/quiet/ui/card"
import { FormField, Label } from "@/components/quiet/ui/form"
import { Icon, type IconName } from "@/components/quiet/ui/icon"
import {
  DOCUMENT_EXTENSIONS,
  DOCUMENT_LABEL,
  DOCUMENT_TYPES,
  type DocumentType,
  IDENTITY_BUCKET,
  MAX_DOCUMENT_BYTES,
  mergeDocumentPath,
} from "@/lib/accounts/merge-shared"
import { createClientSupabaseClient } from "@/lib/supabase-client"

export interface MergeRequestSummary {
  id: string
  status: "pending" | "approved" | "merged" | "rejected" | "cancelled"
  source_identifier_masked: string
  document_type: DocumentType
  submitted_at: string
  decided_at: string | null
  decision_note: string | null
}

const ACCEPT = Object.keys(DOCUMENT_EXTENSIONS).join(",")

function formatDate(value: string) {
  return new Date(value).toLocaleDateString("en-SZ", { day: "numeric", month: "short", year: "numeric" })
}

function checkFile(file: File | null, what: string): string | null {
  if (!file) return `Add ${what}.`
  if (!DOCUMENT_EXTENSIONS[file.type]) return `${what[0].toUpperCase()}${what.slice(1)} must be a JPG, PNG, WebP, HEIC or PDF.`
  if (file.size > MAX_DOCUMENT_BYTES) return `${what[0].toUpperCase()}${what.slice(1)} must be 10 MB or smaller.`
  return null
}

export function AccountMergeScreen({
  userId,
  signedInAs,
  latest,
}: {
  userId: string
  signedInAs: string
  latest: MergeRequestSummary | null
}) {
  const open = latest && (latest.status === "pending" || latest.status === "approved")
  return (
    <main className="mx-auto flex w-full max-w-[640px] flex-col gap-5 px-4 py-8">
      <div className="flex flex-col gap-1">
        <Link href="/account/settings?tab=security" className="flex items-center gap-1 text-[13px] text-ink-3">
          <Icon name="chevL" size={14} /> Account settings
        </Link>
        <h1 className="text-h1">Merge two accounts</h1>
        <p className="text-[14px] text-ink-3">
          Signed up once with an email and once with a cellphone number? Bring both into this account ({signedInAs}).
          Your tickets, orders and saved events move here, and you can sign in with either.
        </p>
      </div>
      {latest && <RequestStatus request={latest} />}
      {!open && <MergeForm userId={userId} />}
    </main>
  )
}

function RequestStatus({ request }: { request: MergeRequestSummary }) {
  const router = useRouter()
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const copy: Record<MergeRequestSummary["status"], { title: string; body: string; icon: IconName }> = {
    pending: {
      title: "We're checking your ID",
      body: "Someone from our team reviews every request by hand, usually within 2 working days. We'll let you know when it's done.",
      icon: "clock",
    },
    approved: {
      title: "Approved — finishing up",
      body: "Your accounts are being joined. This usually takes a few minutes.",
      icon: "loader",
    },
    merged: {
      title: "Accounts merged",
      body: `Everything from ${request.source_identifier_masked} is now in this account, and you can sign in with either.`,
      icon: "checkCircle",
    },
    rejected: {
      title: "We couldn't approve this request",
      body: request.decision_note ?? "Your request was declined.",
      icon: "alertCircle",
    },
    cancelled: { title: "Request cancelled", body: "You cancelled this request and your documents were deleted.", icon: "close" },
  }
  const c = copy[request.status]

  async function cancel() {
    setPending(true)
    setError(null)
    const res = await cancelAccountMergeRequestAction(request.id)
    setPending(false)
    if (!res.ok) setError(res.error ?? "Couldn't cancel.")
    else router.refresh()
  }

  return (
    <Card>
      <CardBody className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <Icon name={c.icon} size={20} className={request.status === "rejected" ? "text-danger" : "text-accent"} />
          <div className="flex flex-col gap-1">
            <p className="text-h3">{c.title}</p>
            <p className="text-[14px] text-ink-2">{c.body}</p>
            <p className="font-mono text-[11px] uppercase tracking-wider text-ink-4">
              {request.source_identifier_masked} · {DOCUMENT_LABEL[request.document_type]} · sent {formatDate(request.submitted_at)}
            </p>
          </div>
        </div>
        {request.status === "pending" && (
          <div>
            <Button variant="ghost" size="sm" onClick={cancel} disabled={pending}>
              {pending ? "Cancelling…" : "Cancel request"}
            </Button>
          </div>
        )}
        {error && <p className="text-[13px] text-danger">{error}</p>}
        {request.status === "rejected" && <p className="text-[13px] text-ink-3">You can send a new request below.</p>}
      </CardBody>
    </Card>
  )
}

function MergeForm({ userId }: { userId: string }) {
  const router = useRouter()
  const [identifier, setIdentifier] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [documentType, setDocumentType] = React.useState<DocumentType>("national_id")
  const [idFile, setIdFile] = React.useState<File | null>(null)
  const [selfie, setSelfie] = React.useState<File | null>(null)
  const [consent, setConsent] = React.useState(false)
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (pending) return
    setError(null)
    const fileError = checkFile(idFile, "a photo of your ID") ?? checkFile(selfie, "a selfie")
    if (fileError) return setError(fileError)
    if (!consent) return setError("Tick the box to agree to the ID check.")

    const supabase = createClientSupabaseClient()
    if (!supabase) return setError("Not available right now.")
    const batch = crypto.randomUUID()
    const idPath = mergeDocumentPath(userId, batch, "id", idFile!.type)
    const selfiePath = mergeDocumentPath(userId, batch, "selfie", selfie!.type)
    if (!idPath || !selfiePath) return setError("Use a JPG, PNG, WebP, HEIC or PDF file.")

    setPending(true)
    try {
      const bucket = supabase.storage.from(IDENTITY_BUCKET)
      const [a, b] = await Promise.all([
        bucket.upload(idPath, idFile!, { contentType: idFile!.type, upsert: false }),
        bucket.upload(selfiePath, selfie!, { contentType: selfie!.type, upsert: false }),
      ])
      if (a.error || b.error) {
        setError("We couldn't upload your documents. Check your connection and try again.")
        return
      }
      const res = await submitAccountMergeRequestAction({
        identifier,
        password,
        documentType,
        idDocumentPath: idPath,
        selfiePath,
        consent,
      })
      if (!res.ok) setError(res.error ?? "We couldn't send your request.")
      else {
        setPassword("")
        router.refresh()
      }
    } finally {
      setPending(false)
    }
  }

  return (
    <Card>
      <form onSubmit={submit}>
        <CardBody className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-h3">1. Your other account</p>
            <p className="text-[13px] text-ink-3">We check the password to make sure it&apos;s yours. You won&apos;t be signed out here.</p>
          </div>
          <FormField
            label="Email or cellphone number"
            name="otherIdentifier"
            autoComplete="off"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            required
          />
          <FormField
            label="Password"
            name="otherPassword"
            type="password"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </CardBody>
        <CardDivider />
        <CardBody className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-h3">2. Prove it&apos;s you</p>
            <p className="text-[13px] text-ink-3">
              A clear photo of your ID and a selfie. Our team compares them by hand and deletes both 30 days after deciding.
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label>Type of ID</Label>
            <div className="flex flex-wrap gap-2">
              {DOCUMENT_TYPES.map((type) => (
                <Button
                  key={type}
                  type="button"
                  size="sm"
                  variant={documentType === type ? "primary" : "outline"}
                  aria-pressed={documentType === type}
                  onClick={() => setDocumentType(type)}
                >
                  {DOCUMENT_LABEL[type]}
                </Button>
              ))}
            </div>
          </div>
          <FileField label={`Photo of your ${DOCUMENT_LABEL[documentType].toLowerCase()}`} file={idFile} onChange={setIdFile} />
          <FileField label="Selfie" hint="Your face, clearly lit, no sunglasses." file={selfie} onChange={setSelfie} capture="user" />
          <label className="flex items-start gap-2 text-[13px] text-ink-2">
            <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              I agree to Ticketiv staff viewing these images only to confirm both accounts are mine. Merging can&apos;t be
              undone: the other account is closed and everything in it moves here.
            </span>
          </label>
          {error && (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          )}
          <div>
            <Button type="submit" variant="primary" size="md" disabled={pending}>
              {pending ? "Sending…" : "Send for review"}
            </Button>
          </div>
        </CardBody>
      </form>
    </Card>
  )
}

function FileField({
  label,
  hint,
  file,
  onChange,
  capture,
}: {
  label: string
  hint?: string
  file: File | null
  onChange: (file: File | null) => void
  capture?: "user" | "environment"
}) {
  const id = React.useId()
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {hint && <p className="text-[12px] text-ink-3">{hint}</p>}
      <input
        id={id}
        type="file"
        accept={ACCEPT}
        capture={capture}
        onChange={(e) => onChange(e.target.files?.[0] ?? null)}
        className="text-[13px] text-ink-2 file:mr-3 file:rounded-md file:border file:border-line-2 file:bg-surface file:px-3 file:py-1.5 file:text-[13px] file:font-medium"
      />
      {file && <p className="font-mono text-[11px] uppercase tracking-wider text-ink-4">{file.name}</p>}
    </div>
  )
}
