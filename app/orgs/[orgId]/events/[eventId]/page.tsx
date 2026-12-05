import { redirect } from "next/navigation"
import Link from "next/link"

import { Card } from "@/components/quiet/ui/card"
import { Icon } from "@/components/quiet/ui/icon"
import { EventManagementTabs } from "@/components/event-management-tabs"
import { getMyOrgCapabilities } from "@/lib/data/organizer/access"
import { requireOrganizerEventManager } from "@/lib/org-management"
import { DuplicateEventButton } from "../_components/duplicate-event-button"
import { EventStatusBar } from "./_components/event-status-bar"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { requireEventManager } from "@/lib/organizer/access"
import { getEventNextAction, type JourneyEvent } from "../../_lib/organizer-next-action"

export const dynamic = "force-dynamic"

interface EventDetailPageProps {
  params: Promise<{
    orgId: string
    eventId: string
  }>
}

export default async function EventDetailPage({ params }: EventDetailPageProps) {
  const { orgId, eventId } = await params
  const access = await requireEventManager(orgId, eventId)
  const { event } = await requireOrganizerEventManager<JourneyEvent & {
    org_id: string
    description: string | null
    cover_image_url: string | null
  }>(
    orgId,
    eventId,
    "id, title, starts_at, ends_at, status, cover_image_url, description, org_id, cancelled_at, tz, venues(tz), event_dates(starts_at, ends_at)",
  )
  // Pause / cancel / archive: owners, admins and platform admins (was on the
  // retired Operations page).
  const canManageStatus =
    access.isPlatformAdmin || access.storedRole === "organizer_owner" || access.storedRole === "organizer_admin"
  let issuedTickets = 0
  if (canManageStatus) {
    const supabase = createServerSupabaseClient()
    const { data: stats } = supabase
      ? await (supabase as any).from("event_live_stats").select("tickets_sold").eq("event_id", eventId).maybeSingle()
      : { data: null }
    issuedTickets = Number(stats?.tickets_sold ?? 0)
  }
  const caps = await getMyOrgCapabilities(orgId)

  if (!event) return redirect("/403")

  const eventPath = `/orgs/${orgId}/events/${eventId}`
  const nextAction = caps.manage ? getEventNextAction(orgId, event) : null
  const destinations = [
    { label: "Overview", href: eventPath, visible: true },
    { label: "Setup", href: `/orgs/${orgId}/events/${eventId}/edit?step=basics`, visible: caps.manage },
    { label: "Orders", href: `/orgs/${orgId}/events/${eventId}/orders`, visible: caps.manage },
    { label: "Door", href: `/orgs/${orgId}/events/${eventId}/door`, visible: caps.manage || caps.staff },
  ].filter((item) => item.visible)

  return (
    <main className="flex-1 overflow-auto">
      <div className="container mx-auto flex flex-col gap-6 p-6">
        <div>
          <div className="flex flex-wrap items-center gap-4">
            <Link href={`/orgs/${orgId}/events`} className="inline-flex items-center gap-1.5 text-[13px] text-ink-3 underline-offset-4 hover:underline">
              <Icon name="chevL" size={14} /> Back to events
            </Link>
            <Link href={`/orgs/${orgId}/dashboard`} className="inline-flex items-center gap-1.5 text-[13px] text-ink-3 underline-offset-4 hover:underline">
              Workspace dashboard
            </Link>
          </div>
          <div className="mt-4 flex items-start justify-between gap-4">
            <h1 className="text-h1">{event.title}</h1>
            <div className="flex flex-wrap items-center gap-2">
              {nextAction && nextAction.kind !== "overview" && (
                <Link href={nextAction.href} className="inline-flex items-center gap-2 rounded-md bg-ink px-4 py-2 text-sm font-semibold text-surface">
                  {nextAction.label} <Icon name="arrowR" size={16} />
                </Link>
              )}
              {canManageStatus && (
                <EventStatusBar orgId={orgId} eventId={eventId} status={event.status ?? ""} issuedTickets={issuedTickets} />
              )}
              {caps.manage && <DuplicateEventButton orgId={orgId} eventId={eventId} />}
            </div>
          </div>
          {event.description && <p className="mt-1 text-[14px] text-ink-3">{event.description}</p>}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Event workspace" className="flex flex-wrap gap-2">
            {destinations.map((item) => (
              <Link key={item.label} href={item.href} className="rounded-md border border-line px-3 py-2 text-sm font-medium hover:bg-surface">
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="flex flex-wrap gap-3 text-[13px]">
            {caps.manage && <Link href={`/orgs/${orgId}/events/${eventId}/edit?step=tickets`} className="text-accent underline-offset-4 hover:underline">Ticket setup</Link>}
            {caps.manage && <Link href={`${eventPath}/guide`} className="text-accent underline-offset-4 hover:underline">Attendee guide</Link>}
            {caps.payouts && <Link href={`/orgs/${orgId}/finance`} className="text-accent underline-offset-4 hover:underline">Finance</Link>}
          </div>
        </div>

        {event.cover_image_url && (
          <Card className="overflow-hidden">
            <div className="h-64 w-full overflow-hidden">
              <img src={event.cover_image_url} alt={event.title ?? ""} className="h-full w-full object-cover" />
            </div>
          </Card>
        )}

        <EventManagementTabs
          eventId={eventId}
          orgId={orgId}
          event={{
            id: event.id,
            title: event.title ?? "",
            date: event.starts_at ?? "",
            status: event.status ?? "",
          }}
        />
      </div>
    </main>
  )
}
