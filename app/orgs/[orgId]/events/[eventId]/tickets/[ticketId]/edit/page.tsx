import { redirect } from "next/navigation"
import Link from "next/link"
import { Icon } from "@/components/quiet/ui/icon"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { TicketTypeForm } from "../../_components/ticket-type-form"
import { requireEventManager } from "@/lib/organizer/access"
import { getActivePlatformFeeRate } from "@/lib/fees/active-platform-fee"

export default async function EditTicketTypePage({
  params,
}: {
  params: Promise<{ orgId: string; eventId: string; ticketId: string }>
}) {
  const { orgId, eventId, ticketId } = await params
  await requireEventManager(orgId, eventId)

  const supabase = createServerSupabaseClient()
  if (!supabase) return redirect("/login")

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return redirect("/login")

  const { data: ticketType } = await supabase
    .from("ticket_types")
    .select("id, name, price_cents, currency, quota, per_user_limit, sales_status, payment_providers")
    .eq("id", ticketId)
    .eq("event_id", eventId)
    .maybeSingle()

  if (!ticketType) return redirect(`/orgs/${orgId}/events/${eventId}/tickets`)
  const feeRate = await getActivePlatformFeeRate(supabase)

  return (
    <main className="flex-1 overflow-auto">
      <div className="container mx-auto flex flex-col gap-6 p-6">
        <div className="flex items-center gap-3">
          <Link
            href={`/orgs/${orgId}/events/${eventId}/tickets`}
            aria-label="Back to ticket types"
            className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink hover:bg-bg"
          >
            <Icon name="chevL" size={16} />
          </Link>
          <h1 className="text-h1">Edit ticket type</h1>
        </div>

        <TicketTypeForm
          orgId={orgId}
          eventId={eventId}
          ticketTypeId={ticketId}
          feeRate={feeRate}
          defaultValues={ticketType}
        />
      </div>
    </main>
  )
}
