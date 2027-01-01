import { redirect } from "next/navigation"

import { deleteExternalTourDateAction, saveExternalTourDateAction } from "@/app/manage/artists/[artistId]/tour-dates/actions"
import { ExternalTourDateForm, RemoveExternalTourDateButton } from "@/components/artists/external-tour-date-forms"
import { Card, CardBody } from "@/components/quiet/ui/card"
import { Chip } from "@/components/quiet/ui/chip"
import { getArtistAccess } from "@/lib/artists/access"
import { checkExternalTicketUrl, splitExternalDates, type ArtistExternalDateRow } from "@/lib/artists/external-dates"
import { tourDateParts } from "@/lib/events/artist-tour-dates"
import { createServerSupabaseClient } from "@/lib/supabase-server"

export const dynamic = "force-dynamic"

/** TICK-563: the artist's own tour dates, sold on other sites. Owners and managers only. */
export default async function ArtistTourDatesPage({ params }: { params: Promise<{ artistId: string }> }) {
  const { artistId } = await params
  const access = await getArtistAccess(artistId)
  if (!access) return redirect("/403")

  const supabase = createServerSupabaseClient() as any
  const { data } = supabase
    ? await supabase
        .from("artist_external_dates")
        .select("id, title, starts_at, tz, venue_name, city, country, ticket_url")
        .eq("artist_id", artistId)
        .order("starts_at", { ascending: true })
        .limit(200)
    : { data: [] }
  const rows = (data ?? []) as ArtistExternalDateRow[]
  const { upcoming, past } = splitExternalDates(rows)

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-8 md:px-10">
      <header className="flex flex-col gap-1">
        <span className="font-mono text-[11px] uppercase tracking-wider text-ink-3">Tour dates elsewhere</span>
        <h1 className="text-h1">{access.artist.name}</h1>
        <p className="text-[13px] text-ink-3">
          List shows that sell tickets on another site. They appear on your artist page with a &ldquo;Tickets elsewhere&rdquo; tag and a
          link to that site. Shows sold on Ticketiv appear by themselves once an organiser adds you to the lineup.
        </p>
      </header>

      <Card>
        <CardBody className="p-5">
          <ExternalTourDateForm artistId={artistId} action={saveExternalTourDateAction} />
        </CardBody>
      </Card>

      <section className="flex flex-col gap-3" aria-labelledby="listed-heading">
        <h2 id="listed-heading" className="text-h3">Upcoming · {upcoming.length}</h2>
        {upcoming.length === 0 ? (
          <p className="text-[13px] text-ink-3">No dates listed yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface">
            {upcoming.map((row) => (
              <DateRow key={row.id} row={row} artistId={artistId} />
            ))}
          </ul>
        )}
      </section>

      {past.length > 0 ? (
        <section className="flex flex-col gap-3" aria-labelledby="past-heading">
          <h2 id="past-heading" className="text-h3">Past · {past.length}</h2>
          <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-[var(--radius-lg)] border border-line bg-surface">
            {past.map((row) => (
              <DateRow key={row.id} row={row} artistId={artistId} />
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  )
}

function DateRow({ row, artistId }: { row: ArtistExternalDateRow; artistId: string }) {
  const parts = tourDateParts(row.starts_at, row.tz ?? undefined)
  const link = checkExternalTicketUrl(row.ticket_url)
  return (
    <li className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <div className="truncate text-[14px] font-semibold text-ink">{row.title || `${row.venue_name}, ${row.city}`}</div>
        <div className="mt-0.5 font-mono text-[11px] uppercase text-ink-3">
          {[parts ? `${parts.weekday} ${parts.day} ${parts.month} ${parts.year} ${parts.time}` : null, row.venue_name, row.city].filter(Boolean).join(" · ")}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Chip size="sm" variant="muted">Tickets elsewhere</Chip>
          {link.ok ? <span className="truncate text-[12px] text-ink-3">{link.host}</span> : <span className="text-[12px] text-danger">Link no longer valid</span>}
        </div>
      </div>
      <RemoveExternalTourDateButton artistId={artistId} id={row.id} action={deleteExternalTourDateAction} />
    </li>
  )
}
