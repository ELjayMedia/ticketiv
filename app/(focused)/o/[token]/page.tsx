import Link from "next/link"
import { DEFAULT_EVENT_TIME_ZONE } from "@ticketiv/shared"

import { Card, CardBody, CardDivider } from "@/components/quiet/ui/card"
import { Chip } from "@/components/quiet/ui/chip"
import { Icon } from "@/components/quiet/ui/icon"
import {
  ForwardTicketButton,
  ShareOrderButton,
} from "@/components/quiet/screens/tickets/order-bundle-actions"
import { TokenRecoveryScreen } from "@/components/quiet/screens/tickets/token-recovery"
import { APP_URL } from "@/lib/env"
import { ticketDisplayStatus, type TicketDisplayStatus } from "@/lib/mappers/tickets"
import { getTicketivPublicOrigin } from "@/lib/public-url"
import { MyTicketsViewSchema, type MyTicketsView } from "@/lib/schemas/views"
import { createAdminClient } from "@/lib/supabase/admin"
import { guestGuidePath } from "@/lib/guest-companion"
import { issueTicketToken, verifyOrderToken } from "@/lib/ticket-tokens"

const TICKET_BASE_URL = getTicketivPublicOrigin(process.env.NEXT_PUBLIC_TICKET_BASE_URL ?? APP_URL)

// TICK-77 — Order-level capability-token route.
//
// Opens the buyer's full order from a delivered link, listing every issued
// ticket in the bundle. Each row links to its own per-item /t/{token} page
// (same secret, same TTL, view-only) so a buyer can forward a single ticket
// to a friend on WhatsApp without leaking the whole order.
//
// Capability-scoped to one order id; no mutations reachable. Live status is
// read from v_my_tickets, so transferred/refunded/revoked/checked-in tickets
// show their badge accurately.

export const metadata = { title: "Your tickets", robots: { index: false, follow: false } }
export const dynamic = "force-dynamic"

const STATUS_LABEL: Record<TicketDisplayStatus, string> = {
  issued: "Valid",
  checked_in: "Checked in",
  transferred: "Transferred",
  refunded: "Refunded",
  revoked: "Revoked",
}

const STATUS_VARIANT: Record<TicketDisplayStatus, "active" | "muted" | "default"> = {
  issued: "active",
  checked_in: "muted",
  transferred: "muted",
  refunded: "muted",
  revoked: "muted",
}

export default async function OrderTokenPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const verification = verifyOrderToken(token)
  if (!verification.ok) return <TokenRecoveryScreen reason={verification.reason} />

  const admin = createAdminClient()
  const { data: rawRows } = await admin
    .from("v_my_tickets")
    .select("*")
    .eq("order_id", verification.orderId)

  if (!rawRows || rawRows.length === 0) return <TokenRecoveryScreen reason="bad_signature" />

  const rows: MyTicketsView[] = []
  for (const raw of rawRows) {
    const parsed = MyTicketsViewSchema.safeParse(raw)
    if (parsed.success) rows.push(parsed.data)
  }
  if (rows.length === 0) return <TokenRecoveryScreen reason="malformed" />

  // Reuse the same expiry the order token was issued with — keeps per-item
  // links from outliving the bundle link the buyer was given.
  const perItemExpSeconds = Math.floor(verification.expiresAt.getTime() / 1000)
  const eventTitle = rows[0].event_title
  // TICK-510: a day-specific order shows its session, not the event start.
  const startIso = rows[0].admission_starts_at ?? rows[0].event_starts_at
  const start = startIso ? new Date(startIso) : null

  const orderUrl = `${TICKET_BASE_URL}/o/${token}`
  const boughtAsGuest = await isGuestOrder(admin, verification.orderId)

  return (
    <main className="flex min-h-dvh flex-col bg-bg">
      <div className="container mx-auto flex w-full max-w-md flex-col gap-5 px-4 py-8">
        <div className="flex flex-col gap-1">
          <p className="text-label">Your tickets</p>
          <h1 className="text-h1">{eventTitle}</h1>
          {start && (
            <p className="text-[13px] text-ink-3">
              {start.toLocaleString("en-SZ", { timeZone: DEFAULT_EVENT_TIME_ZONE, dateStyle: "medium", timeStyle: "short" })}
            </p>
          )}
        </div>

        <Card>
          <CardBody className="flex items-center justify-between gap-3 px-5 py-3">
            <p className="text-label">{rows.length} {rows.length === 1 ? "ticket" : "tickets"}</p>
            <ShareOrderButton url={orderUrl} eventTitle={eventTitle} ticketCount={rows.length} />
          </CardBody>
          <CardDivider />
          <div className="divide-y divide-line">
            {rows.map((row) => {
              const status = ticketDisplayStatus(row)
              const display: TicketDisplayStatus = status === "pending" ? "issued" : status
              const itemToken = issueTicketToken(row.order_item_id, perItemExpSeconds)
              const href = itemToken ? `/t/${itemToken}` : `/tickets/${row.order_item_id}`
              const absoluteHref = itemToken ? `${TICKET_BASE_URL}${href}` : null
              return (
                <div
                  key={row.order_item_id}
                  className="flex items-center justify-between gap-3 px-5 py-4 transition-colors hover:bg-surface-2"
                >
                  <Link href={href} className="flex flex-1 items-center justify-between gap-3">
                    <div className="flex flex-col gap-0.5">
                      <p className="text-[14px] font-semibold text-ink">{row.ticket_type_name ?? "General"}</p>
                      <p className="font-mono text-[11px] uppercase tracking-wider text-ink-3">
                        Ticket · {row.order_item_id.slice(0, 6).toUpperCase()}
                      </p>
                    </div>
                    <Chip size="sm" variant={STATUS_VARIANT[display]}>{STATUS_LABEL[display]}</Chip>
                  </Link>
                  {itemToken && display === "issued" ? (
                    <Link href={guestGuidePath(itemToken)} className="text-[12px] font-semibold text-accent">
                      Event guide
                    </Link>
                  ) : null}
                  {absoluteHref && display === "issued" ? (
                    <ForwardTicketButton
                      url={absoluteHref}
                      eventTitle={eventTitle}
                      ticketTypeName={row.ticket_type_name ?? "General"}
                    />
                  ) : (
                    <Icon name="chevR" size={16} className="text-ink-3" />
                  )}
                </div>
              )
            })}
          </div>
        </Card>

        <p className="px-1 text-[12px] text-ink-3">
          Tap a ticket to open it, or use Forward to send just that ticket to a friend. Each ticket has its own secure QR.
        </p>

        {boughtAsGuest && (
          <Card>
            <CardBody className="flex flex-col gap-3 p-5">
              <div className="flex items-start gap-3">
                <Icon name="user" size={18} className="mt-0.5 text-ink-3" />
                <div className="flex flex-col gap-1">
                  <p className="text-[14px] font-semibold text-ink">Keep these tickets in an account</p>
                  <p className="text-[13px] text-ink-3">
                    Create a free Ticketiv account with the email or cellphone number you bought with, and these
                    tickets move into it: open them on any device and find them next time.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  href="/signup?next=/tickets"
                  className="inline-flex h-9 items-center rounded-[var(--radius-md)] bg-ink px-4 text-[13px] font-semibold text-surface"
                >
                  Create an account
                </Link>
                <Link
                  href="/login?next=/tickets"
                  className="inline-flex h-9 items-center rounded-[var(--radius-md)] border border-line px-4 text-[13px] font-semibold text-ink"
                >
                  I have one
                </Link>
              </div>
            </CardBody>
          </Card>
        )}
      </div>
    </main>
  )
}

/**
 * True when the order was bought in a guest (anonymous) checkout session. The
 * sign-up prompt never includes the buyer's contact details: this link is
 * often forwarded.
 */
async function isGuestOrder(admin: ReturnType<typeof createAdminClient>, orderId: string): Promise<boolean> {
  try {
    const { data: order } = await admin.from("orders").select("buyer_id").eq("id", orderId).maybeSingle()
    if (!order?.buyer_id) return false
    const { data } = await admin.auth.admin.getUserById(order.buyer_id)
    return Boolean((data.user as { is_anonymous?: boolean } | null)?.is_anonymous)
  } catch {
    return false
  }
}
