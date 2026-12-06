"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useRef, useState, type FormEvent } from "react"
import { claimFreeTicketsAction } from "@/app/(focused)/events/[id]/checkout/free-claim-actions"
import type { CheckoutCartLine } from "@/lib/checkout/pricing"

export function FreeClaimForm({ eventId, lines, editTicketsHref, defaultBuyerEmail }: {
  eventId: string
  lines: readonly CheckoutCartLine[]
  editTicketsHref: string
  defaultBuyerEmail: string
}) {
  const router = useRouter()
  const [email, setEmail] = useState(defaultBuyerEmail)
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const claimId = useRef<string | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setSubmitting(true)
    setError("")
    claimId.current ??= crypto.randomUUID()
    try {
      const result = await claimFreeTicketsAction(eventId, lines.map(({ ticketTypeId, quantity }) => ({
        ticketTypeId, quantity,
      })), email, claimId.current)
      if (result.ok) {
        router.replace(`/orders/${result.orderId}/confirmation`)
        return
      }
      setError(result.error)
    } catch {
      setError("Couldn’t confirm your claim. Check My Tickets before trying again.")
    }
    busy.current = false
    setSubmitting(false)
  }

  return (
    <main className="mx-auto min-h-dvh max-w-lg px-5 py-12">
      <Link href={editTicketsHref} className="text-sm underline">Edit tickets</Link>
      <h1 className="mt-6 text-2xl font-semibold">Claim your free tickets</h1>
      <ul className="mb-4 mt-4 space-y-2">
        {lines.map((line) => (
          <li key={line.ticketTypeId}>{line.quantity} × {line.name}</li>
        ))}
      </ul>
      <form onSubmit={submit} className="space-y-3">
        <label htmlFor="free-claim-email" className="block font-medium">Email address</label>
        <input
          id="free-claim-email" name="email" className="block w-full rounded-md border border-line px-3 py-2"
          type="email" autoComplete="email" required maxLength={254} value={email}
          onChange={(event) => setEmail(event.target.value)} aria-describedby="free-claim-email-help"
        />
        <p id="free-claim-email-help" className="text-sm text-ink-3">We use this email to deliver and recover your tickets. No account or payment is needed.</p>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={submitting} className="rounded-md bg-accent px-4 py-2 font-semibold text-white disabled:opacity-60">
          {submitting ? "Claiming tickets…" : "Claim free tickets"}
        </button>
      </form>
    </main>
  )
}
