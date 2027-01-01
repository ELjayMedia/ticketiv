import { createClient } from "@supabase/supabase-js"
import { NextResponse } from "next/server"

import { getPilotTicketivArtistId } from "@/lib/artists/eljaytunes"
import type { ArtistExternalDateRow } from "@/lib/artists/external-dates"
import { toEljayTunesElsewhereShows, toEljayTunesShows, type PublicShowRow } from "@/lib/artists/eljaytunes-shows"
import { getSupabasePublicConfig } from "@/lib/env-public"

const headers = { "Cache-Control": "no-store" }

export async function GET(_request: Request, { params }: { params: Promise<{ artistId: string }> }) {
  const { artistId } = await params
  const id = getPilotTicketivArtistId(artistId)
  if (!id) return NextResponse.json({ error: "not_found" }, { status: 404, headers })

  const config = getSupabasePublicConfig()
  if (!config) return NextResponse.json({ error: "unavailable" }, { status: 503, headers })

  // Anonymous public read under RLS; do not forward cookies or use an admin key.
  const supabase = createClient(config.url, config.anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  try {
    const { data, error } = await supabase.from("event_artists")
      .select("events!inner(id,title,slug,status,visibility,starts_at,ends_at,cancelled_at,event_dates(starts_at,ends_at))")
      .eq("artist_id", id)
      .eq("events.status", "published")
      .eq("events.visibility", "public")
      .is("events.cancelled_at", null)
      .order("starts_at", { referencedTable: "events", ascending: false })
      .limit(100)
      .abortSignal(AbortSignal.timeout(1200))
    if (error) return NextResponse.json({ error: "unavailable" }, { status: 503, headers })
    const events: PublicShowRow[] = (data ?? []).flatMap(({ events }) =>
      Array.isArray(events) ? events : events ? [events] : []
    )
    // TICK-563: the artist's own dates sold elsewhere, as a separate list so
    // the existing `shows` contract is unchanged.
    // A failure here never hides the Ticketiv shows.
    let elsewhere: ArtistExternalDateRow[] = []
    try {
      const { data: rows, error: elsewhereError } = await supabase.from("artist_external_dates")
        .select("id,title,starts_at,tz,venue_name,city,country,ticket_url")
        .eq("artist_id", id)
        .order("starts_at", { ascending: true })
        .limit(50)
        .abortSignal(AbortSignal.timeout(800))
      if (!elsewhereError) elsewhere = (rows ?? []) as ArtistExternalDateRow[]
    } catch {
      elsewhere = []
    }
    return NextResponse.json({
      shows: toEljayTunesShows(events),
      elsewhere: toEljayTunesElsewhereShows(elsewhere),
    }, { headers })
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers })
  }
}
