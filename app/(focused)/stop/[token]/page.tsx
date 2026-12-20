import Link from "next/link"

import { Logo } from "@/components/Logo"
import { maskContact, verifyOptOutToken } from "@/lib/notifications/contact-opt-out"

import { StopMessagesButton } from "./stop-button"

export const metadata = { title: "Stop messages", robots: { index: false, follow: false } }
export const dynamic = "force-dynamic"

export default async function StopMessagesPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const contact = verifyOptOutToken(token)

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-6 py-10">
      <header>
        <Link href="/" aria-label="Back to home"><Logo /></Link>
      </header>
      <section className="flex flex-1 flex-col justify-center gap-4 pb-24 pt-12">
        <p className="font-mono text-[11px] uppercase tracking-wider text-ink-3">Messages from Ticketiv</p>
        {contact ? (
          <>
            <h1 className="text-h1">Stop reminders and news?</h1>
            <p className="text-[14px] leading-6 text-ink-3">
              We won&rsquo;t send account reminders or event news to <span className="font-mono">{maskContact(contact)}</span>.
              You&rsquo;ll still get your tickets and receipts when you buy.
            </p>
            <StopMessagesButton token={token} />
          </>
        ) : (
          <>
            <h1 className="text-h1">This link doesn&rsquo;t work</h1>
            <p className="text-[14px] leading-6 text-ink-3">
              It may have been cut short when it was copied. Open the link from the message again.
            </p>
          </>
        )}
      </section>
    </main>
  )
}
