/**
 * Map `v_my_tickets` rows into the props the Quiet tickets screens want.
 *
 * The view returns one row per `order_item`, scoped by RLS to the current
 * user (buyer_id = auth.uid()). We partition by the event lifecycle to find
 * the featured ticket (next upcoming), the rest of upcoming/live, and past.
 *
 * Status precedence (most-specific wins):
 *   refunded > revoked > transferred > checked_in > issued
 * Pending order_items (order still awaiting payment) are filtered out
 * entirely — they don't belong on the attendee surface.
 */

import { PHOTOS } from "@/lib/photos";
import { DEFAULT_EVENT_TIME_ZONE } from "@ticketiv/shared"
import { formatEventDate, formatTimeRange } from "@/lib/format";
import { resolveRefundPolicy, refundQuoteForHoursBefore, formatRefundWindow } from "@/lib/refund-policy";
import type { MyTicketsView } from "@/lib/schemas/views";
import { ticketDisplayStatus, type TicketDisplayStatus } from "@/lib/ticket-status";
import { isEventPast } from "@/lib/events/lifecycle";

export { ticketDisplayStatus, type TicketDisplayStatus } from "@/lib/ticket-status";

export interface FeaturedTicketProp {
  ticketId: string;
  /** Event the ticket is for — opens the Event Companion. */
  eventId: string;
  orderId: string;
  orderStatus: string;
  orderNumber: string;
  eventTitle: string;
  eventPhoto: string;
  whenLabel: string;
  venueLabel: string;
  seatLabel: string;
  daysUntil: number;
  /** "TODAY" / "TOMORROW" / "IN N DAYS" — pre-formatted for the urgency chip. */
  urgencyLabel: string;
  isEventDay: boolean;
  /** ISO string for the event start — used for refund eligibility check. */
  eventStartsAt: string | null;
  /** ISO string for check-in timestamp — null if not yet checked in. */
  checkedInAt: string | null;
}

export interface TicketListItemProp {
  ticketId: string;
  eventId: string;
  orderId: string;
  orderStatus: string;
  title: string;
  photo: string;
  whenLabel: string;
  venueLabel: string;
  /** ISO string for the event start — used for refund eligibility check. */
  eventStartsAt: string | null;
  /** ISO string for check-in timestamp — null if not yet checked in. */
  checkedInAt: string | null;
  count: number;
  status: TicketDisplayStatus;
}

export interface MyTicketsProps {
  featured?: FeaturedTicketProp;
  upcoming: TicketListItemProp[];
  past: TicketListItemProp[];
  counts: { upcoming: number; past: number; transfers: number };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function shortOrderNumber(orderId: string): string {
  return orderId.slice(0, 6).toUpperCase();
}

/**
 * A ticket is "valid for entry" when it's currently issued and the buyer
 * still holds it. Refunded, revoked, transferred-away and already-used
 * tickets should NOT show a scannable QR.
 */
export function isTicketValidForEntry(row: MyTicketsView): boolean {
  return ticketDisplayStatus(row) === "issued";
}

function urgencyFor(daysUntil: number, msUntil: number): { label: string; isEventDay: boolean } {
  if (msUntil <= 0) return { label: "STARTED", isEventDay: true };
  if (msUntil <= 6 * HOUR_MS) {
    const hours = Math.max(1, Math.round(msUntil / HOUR_MS));
    return { label: `IN ${hours} HR${hours === 1 ? "" : "S"}`, isEventDay: true };
  }
  if (daysUntil <= 0) return { label: "TODAY", isEventDay: true };
  if (daysUntil === 1) return { label: "TOMORROW", isEventDay: false };
  return { label: `IN ${daysUntil} DAYS`, isEventDay: false };
}

function toListItem(row: MyTicketsView): TicketListItemProp {
  const start = row.event_starts_at ? new Date(row.event_starts_at) : null;
  const status = ticketDisplayStatus(row);
  return {
    ticketId: row.order_item_id,
    eventId: row.event_id,
    orderId: row.order_id,
    orderStatus: row.order_status,
    title: row.event_title,
    photo: row.cover_image_url ?? PHOTOS.singer_red,
    whenLabel: start ? `${formatEventDate(start)} · ${formatTimeRange(start)}` : "Date TBA",
    venueLabel: row.venue_name ?? "Venue TBA",
    eventStartsAt: row.event_starts_at ?? null,
    checkedInAt: row.checked_in_at ?? null,
    count: 1,
    // Pending rows are filtered before this mapper runs.
    status: status === "pending" ? "issued" : status,
  };
}

function toFeatured(row: MyTicketsView): FeaturedTicketProp {
  const start = row.event_starts_at ? new Date(row.event_starts_at) : null;
  const msUntil = start ? start.getTime() - Date.now() : 0;
  const daysUntil = start ? Math.max(0, Math.ceil(msUntil / DAY_MS)) : 0;
  const urgency = urgencyFor(daysUntil, msUntil);
  return {
    ticketId: row.order_item_id,
    eventId: row.event_id,
    orderId: row.order_id,
    orderStatus: row.order_status,
    orderNumber: shortOrderNumber(row.order_id),
    eventTitle: row.event_title,
    eventPhoto: row.cover_image_url ?? PHOTOS.dj_set,
    whenLabel: start ? `${formatEventDate(start).toUpperCase()} · ${formatTimeRange(start)}` : "DATE TBA",
    venueLabel: row.venue_name ?? "Venue TBA",
    seatLabel: row.ticket_type_name ?? "General",
    daysUntil,
    urgencyLabel: urgency.label,
    isEventDay: urgency.isEventDay,
    eventStartsAt: row.event_starts_at ?? null,
    checkedInAt: row.checked_in_at ?? null,
  };
}

export interface RefundCtaData {
  orderId: string;
  available: boolean;
  policyLabel: string;
  refundBps: number | null;
  deadlineLabel: string | null;
  /** "Fri 30 Oct" — the last day a refund could be requested; null without policy bands. */
  deadlineDate: string | null;
}

export interface TicketViewProp {
  id: string;
  orderId: string;
  orderNumber: string;
  positionLabel: string;
  totalInOrder: number;
  eventTitle: string;
  eventPhoto: string;
  dateLabel: string;
  timeLabel: string;
  /** Empty when unknown (e.g. anonymous guest without a profile) — the UI hides the row. */
  holderName: string;
  typeLabel: string;
  venueName: string;
  venueAddress: string;
  /** The QR encoder reads this. Empty string when the ticket isn't valid. */
  qrCode: string;
  /** True only when the ticket is issued and not yet used / transferred / refunded / revoked. */
  isValid: boolean;
  status: TicketDisplayStatus;
  /** Auth-scoped owner key used only to isolate device copies between accounts. */
  offlineOwnerId: string;
  /** ISO time after which the service worker removes the device copy. */
  offlineExpiresAt: string;
  /** Null when refund policy data was not fetched. */
  refundCta: RefundCtaData | null;
}

const DEADLINE_FMT = new Intl.DateTimeFormat("en-GB", { timeZone: DEFAULT_EVENT_TIME_ZONE, weekday: "short", day: "numeric", month: "short" });

export function mapTicketView(
  row: MyTicketsView,
  opts: {
    position?: number;
    totalInOrder?: number;
    holderName?: string;
    refundPolicy?: unknown;
    offlineExpiresAt?: string;
  } = {},
): TicketViewProp {
  const start = row.event_starts_at ? new Date(row.event_starts_at) : null;
  const displayStart = row.admission_starts_at ? new Date(row.admission_starts_at) : start;
  const status = ticketDisplayStatus(row);
  const valid = status === "issued";

  let refundCta: RefundCtaData | null = null;
  if ("refundPolicy" in opts) {
    const policy = resolveRefundPolicy(opts.refundPolicy);
    const msUntil = start ? Math.max(0, start.getTime() - Date.now()) : 0;
    const hoursBefore = msUntil / (60 * 60 * 1000);
    const band = refundQuoteForHoursBefore(policy, hoursBefore);
    const available = valid && band !== null && band.refundBps > 0;

    let deadlineLabel: string | null = null;
    let deadlineDate: string | null = null;
    if (policy.bands.length > 0 && start) {
      const lastBand = policy.bands[policy.bands.length - 1];
      const deadline = new Date(start.getTime() - lastBand.hoursBefore * 60 * 60 * 1000);
      deadlineDate = DEADLINE_FMT.format(deadline);
      deadlineLabel = `Refund by ${deadlineDate}`;
    }

    refundCta = {
      orderId: row.order_id,
      available,
      policyLabel: `${policy.label} · ${formatRefundWindow(policy)}`,
      refundBps: band?.refundBps ?? null,
      deadlineLabel,
      deadlineDate,
    };
  }

  return {
    id: row.order_item_id,
    orderId: row.order_id,
    orderNumber: shortOrderNumber(row.order_id),
    positionLabel: opts.totalInOrder ? `${opts.position ?? 1} of ${opts.totalInOrder}` : "1 of 1",
    totalInOrder: opts.totalInOrder ?? 1,
    eventTitle: row.event_title,
    eventPhoto: row.cover_image_url ?? PHOTOS.dj_set,
    dateLabel: displayStart ? formatEventDate(displayStart) : "Date TBA",
    timeLabel: displayStart ? formatTimeRange(displayStart) : "",
    holderName: opts.holderName?.trim() ?? "",
    typeLabel: row.ticket_type_name ?? "General",
    venueName: row.venue_name ?? "Venue TBA",
    venueAddress: row.venue_address ?? "",
    qrCode: valid ? row.ticket_code : "",
    isValid: valid,
    status: status === "pending" ? "issued" : status,
    offlineOwnerId: row.current_owner_id ?? row.buyer_id,
    offlineExpiresAt: opts.offlineExpiresAt ?? new Date(Date.now() + 7 * DAY_MS).toISOString(),
    refundCta,
  };
}

/**
 * Tickets for "Download all" (/tickets/print): valid for entry and not yet
 * past, soonest first. Used, transferred, refunded and revoked tickets have
 * no QR to print.
 */
export function printableTicketRows(rows: MyTicketsView[], nowMs: number = Date.now()): MyTicketsView[] {
  const startOf = (row: MyTicketsView) => row.admission_starts_at ?? row.event_starts_at;
  return rows
    .filter((row) => isTicketValidForEntry(row))
    .filter((row) => !isEventPast({ eventStartsAt: row.event_starts_at, eventEndsAt: row.event_ends_at, nowMs }))
    .sort((a, b) => {
      const at = startOf(a) ? new Date(startOf(a)!).getTime() : Number.MAX_SAFE_INTEGER;
      const bt = startOf(b) ? new Date(startOf(b)!).getTime() : Number.MAX_SAFE_INTEGER;
      return at - bt;
    });
}

export function mapMyTickets(rows: MyTicketsView[]): MyTicketsProps {
  const now = Date.now();

  // Pending order_items belong on the confirmation page, not the ticket list.
  // Everything else (issued / checked_in / transferred / refunded / revoked)
  // is fair game — but featured-eligible is narrower (must be valid + future).
  const visible = rows.filter((r) => ticketDisplayStatus(r) !== "pending");

  // Event history is schedule-driven. A scan changes ticket state to
  // checked_in, but the ticket remains in the active event context until the
  // final occurrence has ended and the operational grace window has elapsed.
  const isPastTicket = (row: MyTicketsView): boolean =>
    isEventPast({
      eventStartsAt: row.event_starts_at,
      eventEndsAt: row.event_ends_at,
      nowMs: now,
    });

  const sortTime = (row: MyTicketsView): number =>
    row.event_starts_at ? new Date(row.event_starts_at).getTime() : Number.MAX_SAFE_INTEGER;

  const upcomingRows = visible
    .filter((r) => !isPastTicket(r))
    .sort((a, b) => sortTime(a) - sortTime(b));

  const pastRows = visible
    .filter(isPastTicket)
    .sort((a, b) => {
      const ax = a.event_starts_at ? new Date(a.event_starts_at).getTime() : 0;
      const bx = b.event_starts_at ? new Date(b.event_starts_at).getTime() : 0;
      return bx - ax;
    });

  const featuredRow = upcomingRows.find((r) => isTicketValidForEntry(r));
  const restUpcoming = featuredRow
    ? upcomingRows.filter((r) => r.order_item_id !== featuredRow.order_item_id)
    : upcomingRows;

  return {
    featured: featuredRow ? toFeatured(featuredRow) : undefined,
    upcoming: restUpcoming.map(toListItem),
    past: pastRows.map(toListItem),
    counts: {
      upcoming: upcomingRows.length,
      past: pastRows.length,
      transfers: 0,
    },
  };
}
