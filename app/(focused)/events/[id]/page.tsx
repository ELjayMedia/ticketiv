import { cache, Suspense } from "react";
import { notFound } from "next/navigation";
import { PublicSessionDesktopNav } from "@/components/quiet/shell/public-session-desktop-nav";
import { LiveEventShell } from "@/components/quiet/screens/event-detail/live-event-shell";
import { HoldExpiredBanner } from "@/components/quiet/screens/event-detail/hold-expired-banner";
import { RecordRecentlyViewed } from "@/components/quiet/screens/event-detail/record-recently-viewed";
import { EventViewTracker } from "@/components/analytics/buyer-funnel";
import { getOrganizerRating } from "@/lib/data/reviews";
import { getPublicEventBySlug } from "@/lib/adapters/events";
import { getPublicEventGuide, guidePlanFacts } from "@/lib/data/companion";
import { mapEventDetail, mapDesktopEventDetail } from "@/lib/mappers/event-detail";
import type { EventLineupRow, EventFriendRow } from "@/lib/mappers/event-detail";
import { createPublicSupabaseClient } from "@/lib/supabase-public";
import { eventTimeZone, formatEventDate, formatPriceLabel } from "@/lib/format";
import { asCurrency } from "@/lib/currency";
import { formatBuyerSchedule } from "@/lib/events/buyer-schedule";

// TICK-536: most buyers arrive from a WhatsApp or Facebook link on a cheap
// phone. The page is cached and refreshed at most once a minute, so a buyer
// gets it without waiting on the database. Nothing here may read cookies,
// headers or the query string on the server, or the cache is lost.
export const revalidate = 60;

// generateMetadata and the page read the same event once per render.
const loadEvent = cache(getPublicEventBySlug);

// Build no event pages ahead of time; each is cached on its first visit.
export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const event = await loadEvent(id);
  if (!event) return { title: "Event" };
  return {
    title: event.title,
    description: event.description ?? "Get tickets for this event on Ticketiv.",
  };
}

async function fetchEventExtras(eventId: string, organizerId: string | null) {
  const supabase = createPublicSupabaseClient();
  if (!supabase) {
    return {
      ticketTypes: [] as { id: string; name: string; price_cents: number; quota: number | null }[],
      lineup: [] as EventLineupRow[],
      friends: [] as EventFriendRow[],
      refundPolicy: null as unknown,
      eventZone: null,
      occurrences: [],
      soldCount: null as number | null,
      attendeeCount: null as number | null,
      recentSoldCount: null as number | null,
      organizerEventsHosted: null as number | null,
      liveStats: null as Record<string, unknown> | null,
    };
  }

  const [ttRes, lineupRes, eventRes, liveStatsRes, orgEventsRes, scheduleRes] = await Promise.all([
    supabase
      .from("ticket_types")
      .select("id, name, price_cents, quota")
      .eq("event_id", eventId)
      .order("price_cents", { ascending: true }),
    supabase
      .from("events")
      .select("event_artists(role, artist:artist_id(id, name, slug, image_url))")
      .eq("id", eventId)
      .maybeSingle(),
    supabase.from("events").select("refund_policy,tz").eq("id", eventId).maybeSingle(),
    // Attendee-safe live stats (availability + check-ins only). Ticket sales and
    // revenue live in event_live_stats, which only organizers can read.
    (supabase.rpc as any)("fn_event_public_live_stats", { p_event_id: eventId }).maybeSingle(),
    organizerId
      ? supabase
          .from("events")
          .select("id", { count: "exact", head: true })
          .eq("org_id", organizerId)
          .eq("status", "published")
      : Promise.resolve({ count: null as number | null, error: null }),
    supabase.from("event_dates").select("starts_at,ends_at").eq("event_id", eventId),
  ]);

  if (ttRes.error) console.error("[event-detail] ticket_types:", ttRes.error);
  if (lineupRes.error) console.error("[event-detail] lineup:", lineupRes.error);
  if (eventRes.error) console.error("[event-detail] event metadata:", eventRes.error);
  if (scheduleRes.error) console.error("[event-detail] event dates:", scheduleRes.error);

  type LineupEventRow = {
    event_artists: Array<{
      role: string | null;
      artist: { id: string; name: string; slug: string | null; image_url: string | null } | null;
    }> | null;
  };
  const lineupEvent = lineupRes.data as unknown as LineupEventRow | null;
  const lineup = (lineupEvent?.event_artists ?? [])
    .filter((entry) => entry.artist != null)
    .map((entry) => ({
      artist_id: entry.artist!.id,
      artist_name: entry.artist!.name,
      artist_slug: entry.artist!.slug,
      artist_image_url: entry.artist!.image_url,
      role: entry.role,
    }));

  return {
    ticketTypes: ttRes.data ?? [],
    lineup,
    // Friends-going is user-scoped, so keep it out of the cached public RSC
    // payload. A client/user-scoped enhancement can hydrate this later.
    friends: [] as EventFriendRow[],
    refundPolicy: eventRes.data?.refund_policy ?? null,
    eventZone: eventRes.data?.tz ?? null,
    occurrences: scheduleRes.data ?? [],
    organizerEventsHosted: orgEventsRes && "error" in orgEventsRes && orgEventsRes.error
      ? null
      : orgEventsRes?.count ?? null,
    // Ticket sales are organizer-only: never surface the sold count to
    // attendees, not even as "N going". The going chip uses check-ins or
    // friends going instead.
    soldCount: null as number | null,
    attendeeCount: liveStatsRes.data?.checked_in_count || null,
    recentSoldCount: null as number | null,
    liveStats: liveStatsRes.data ?? null,
  };
}

// Link the venue name to its public page. venues RLS only returns a venue
// the public may see (verified, or hosting a public event), so a hidden
// venue simply stays unlinked.
async function fetchVenueSlug(venueId: string | null): Promise<string | null> {
  if (!venueId) return null;
  const supabase = createPublicSupabaseClient();
  if (!supabase) return null;
  const { data } = await supabase.from("venues").select("slug").eq("id", venueId).maybeSingle();
  return (data as { slug?: string | null } | null)?.slug ?? null;
}

type SponsorRow = { name: string; logo_url: string | null; website_url: string | null; featured: boolean };

async function fetchSponsors(eventId: string) {
  const supabase = createPublicSupabaseClient();
  const res = supabase ? await supabase.rpc("fn_public_event_sponsors", { p_event_id: eventId }) : null;
  if (res?.error) console.error("[event] sponsors read failed", res.error.message);
  return ((res?.data ?? []) as SponsorRow[]).map((s) => ({
    name: s.name,
    logoUrl: s.logo_url,
    websiteUrl: s.website_url,
    featured: Boolean(s.featured),
  }));
}

export default async function EventDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const row = await loadEvent(id);
  if (!row) notFound();

  // TICK-536: everything below depends only on the event, so read it in
  // one round of parallel requests instead of one after another.
  const [extras, guide, organizerRating, venueSlug, sponsorRows] = await Promise.all([
    fetchEventExtras(row.id, row.organizer_id ?? null),
    getPublicEventGuide(row.id),
    getOrganizerRating(row.organizer_id),
    fetchVenueSlug(row.venue_id ?? null),
    fetchSponsors(row.id),
  ]);
  const {
    ticketTypes,
    lineup,
    friends,
    refundPolicy,
    eventZone,
    occurrences,
    soldCount,
    attendeeCount,
    recentSoldCount,
    organizerEventsHosted,
    liveStats,
  } = extras;
  // Organiser's attendee guide: doors, ages, parking, payment lead the facts.
  const planFacts = guidePlanFacts(guide, eventTimeZone(row.venue_tz));

  const trust = {
    organizerRating,
    soldCount,
    attendeeCount,
    recentSoldCount,
    recentSoldWindow: "today" as const,
    supportUrl: "/help",
    organizerEventsHosted,
  };

  const schedule = formatBuyerSchedule(occurrences, eventZone, row.venue_tz);
  const mobile = { ...mapEventDetail(row, { lineup, friends, refundPolicy, ticketTypes, ...trust }), schedule };
  const desktop = mapDesktopEventDetail(row, ticketTypes, {
    lineup,
    friends,
    refundPolicy,
    ...trust,
  });
  // Link the venue name to its public page (hidden venues stay unlinked).
  if (row.venue_id) {
    mobile.venue = { ...mobile.venue, slug: venueSlug };
    desktop.venue = { ...desktop.venue, slug: venueSlug };
  }
  // Sponsors the organiser added (public events only; featured first).
  const sponsors = sponsorRows;
  mobile.sponsors = sponsors;
  desktop.sponsors = sponsors;
  if (planFacts.length) {
    mobile.facts = [...planFacts, ...mobile.facts];
    desktop.facts = [...planFacts, ...desktop.facts];
  }

  const startsAt = row.starts_at ? new Date(row.starts_at) : null;
  const recentSnapshot = {
    slug: row.slug,
    title: row.title,
    photo: row.poster_url ?? "",
    dateShort: startsAt ? formatEventDate(startsAt, null, eventTimeZone(row.venue_tz)) : "Date TBA",
    priceLabel:
      row.min_price_cents !== null && row.min_price_cents !== undefined
        ? formatPriceLabel(row.min_price_cents, asCurrency(row.currency), { prefix: "From" })
        : null,
    category: row.category ?? null,
    lifecycle: mobile.lifecycle === "draft" ? "upcoming" : mobile.lifecycle,
  };

  return (
    <>
      {/* The event page is discovery, not checkout: desktop keeps the site nav.
          Mobile keeps its full-screen event layout. */}
      <div className="sticky top-0 z-40 hidden md:block">
        <PublicSessionDesktopNav />
      </div>
      <Suspense fallback={null}>
        <HoldExpiredBanner />
      </Suspense>
      <RecordRecentlyViewed {...recentSnapshot} />
      <EventViewTracker
        eventId={row.id}
        eventSlug={row.slug}
        category={row.category ?? null}
        fromPriceMinor={row.min_price_cents ?? null}
        ticketTypeCount={ticketTypes.length}
      />
      <LiveEventShell eventId={row.id} mobile={mobile} desktop={{ ...desktop, schedule }} initialStats={liveStats} />
    </>
  );
}
