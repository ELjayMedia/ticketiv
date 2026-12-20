"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useRef, useState, type FormEvent } from "react"
import { claimFreeTicketsAction } from "@/app/(focused)/events/[id]/checkout/free-claim-actions"
import { BuyerContactFields } from "@/components/quiet/screens/checkout/buyer-contact-fields"
import { MarketingOptIn } from "@/components/quiet/screens/checkout/marketing-opt-in"
import { Button } from "@/components/quiet/ui/button"
import { BUYER_CONTACT_BLOCKER, checkBuyerContact } from "@/lib/checkout/contact"
import type { CheckoutCartLine } from "@/lib/checkout/pricing"

export function FreeClaimForm({ eventId, lines, editTicketsHref, defaultBuyerEmail, defaultBuyerPhone = "", phoneDelivery = false }: {
  eventId: string
  lines: readonly CheckoutCartLine[]
  editTicketsHref: string
  defaultBuyerEmail: string
  defaultBuyerPhone?: string
  /** WhatsApp or SMS is configured, so a cellphone alone is enough. */
  phoneDelivery?: boolean
}) {
  const router = useRouter()
  const [email, setEmail] = useState(defaultBuyerEmail)
  const [phone, setPhone] = useState(defaultBuyerPhone)
  const [marketingOptIn, setMarketingOptIn] = useState(false)
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const claimId = useRef<string | null>(null)

  const contact = checkBuyerContact({ email, phone, phoneDelivery })
  const blocker = contact.ok ? null : BUYER_CONTACT_BLOCKER[contact.reason]

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy.current || blocker) return
    busy.current = true
    setSubmitting(true)
    setError("")
    claimId.current ??= crypto.randomUUID()
    try {
      const result = await claimFreeTicketsAction(eventId, lines.map(({ ticketTypeId, quantity }) => ({
        ticketTypeId, quantity,
      })), { email, phone, marketingOptIn }, claimId.current)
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
      <Link href={editTicketsHref} className="text-sm text-ink-2 underline">Edit tickets</Link>
      <h1 className="text-h2 mt-6">Claim your free tickets</h1>
      <ul className="mb-6 mt-4 space-y-2 text-ink-2">
        {lines.map((line) => (
          <li key={line.ticketTypeId}>{line.quantity} × {line.name}</li>
        ))}
      </ul>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <BuyerContactFields
          email={email}
          phone={phone}
          onEmailChange={setEmail}
          onPhoneChange={setPhone}
          phoneDelivery={phoneDelivery}
          emailRequired={false}
          disabled={submitting}
        />
        <p className="text-[13px] text-ink-3">
          We use this to deliver and recover your tickets. No account or payment is needed.
        </p>
        <MarketingOptIn checked={marketingOptIn} onChange={setMarketingOptIn} disabled={submitting} />
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <Button type="submit" variant="primary" size="md" disabled={submitting || !!blocker}>
          {submitting ? "Claiming tickets…" : blocker ?? "Claim free tickets"}
        </Button>
      </form>
    </main>
  )
}
