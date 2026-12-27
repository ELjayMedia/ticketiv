"use server"

import { revalidatePath } from "next/cache"

import type { ArtistActionResult } from "@/app/manage/artists/[artistId]/actions"
import { checkExternalTicketUrl, externalDateErrorMessage, zonedLocalToIso } from "@/lib/artists/external-dates"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { UUID_RE } from "@/lib/venues/core"

const fail = (message: string): ArtistActionResult => ({ ok: false, message })

function text(formData: FormData, key: string, max: number): string | null {
  const v = String(formData.get(key) ?? "").trim()
  return v ? v.slice(0, max) : null
}

function revalidate(artistId: string) {
  revalidatePath(`/manage/artists/${artistId}/tour-dates`)
  revalidatePath(`/artists/${artistId}`)
}

/**
 * TICK-563: add a tour date sold on another site. fn_save_artist_external_date
 * re-checks that the caller owns or manages the artist and the link rules.
 */
export async function saveExternalTourDateAction(_prev: ArtistActionResult | null, formData: FormData): Promise<ArtistActionResult> {
  const artistId = String(formData.get("artistId") ?? "")
  if (!UUID_RE.test(artistId)) return fail("That artist no longer exists.")
  const id = String(formData.get("id") ?? "")
  if (id && !UUID_RE.test(id)) return fail("That date no longer exists.")

  const venue = text(formData, "venueName", 120)
  const city = text(formData, "city", 80)
  if (!venue || !city) return fail("Add the venue and the city.")
  const tz = String(formData.get("tz") ?? "Africa/Mbabane")
  const startsAt = zonedLocalToIso(String(formData.get("date") ?? ""), String(formData.get("time") ?? ""), tz)
  if (!startsAt) return fail("Enter the date and start time.")
  if (!id && Date.parse(startsAt) < Date.now()) return fail("Pick a date that hasn't happened yet.")
  const link = checkExternalTicketUrl(formData.get("ticketUrl"))
  if (!link.ok) {
    return fail(
      link.reason === "ticketiv"
        ? "That link is on Ticketiv. For a show sold on Ticketiv, ask the organiser to add you to the event's lineup instead."
        : "The ticket link must be a full https:// address.",
    )
  }

  const supabase = createServerSupabaseClient() as any
  if (!supabase) return fail("Sign in again and retry.")
  const { error } = await supabase.rpc("fn_save_artist_external_date", {
    p_artist_id: artistId,
    p_id: id || null,
    p_title: text(formData, "title", 120),
    p_starts_at: startsAt,
    p_tz: tz,
    p_venue_name: venue,
    p_city: city,
    p_country: text(formData, "country", 80),
    p_ticket_url: link.url,
  })
  if (error) return fail(externalDateErrorMessage(error))
  revalidate(artistId)
  return { ok: true, message: id ? "Date updated." : "Date added to your tour dates." }
}

export async function deleteExternalTourDateAction(_prev: ArtistActionResult | null, formData: FormData): Promise<ArtistActionResult> {
  const artistId = String(formData.get("artistId") ?? "")
  const id = String(formData.get("id") ?? "")
  if (!UUID_RE.test(artistId) || !UUID_RE.test(id)) return fail("That date no longer exists.")
  const supabase = createServerSupabaseClient() as any
  if (!supabase) return fail("Sign in again and retry.")
  const { error } = await supabase.rpc("fn_delete_artist_external_date", { p_artist_id: artistId, p_id: id })
  if (error) return fail(externalDateErrorMessage(error))
  revalidate(artistId)
  return { ok: true, message: "Removed." }
}
