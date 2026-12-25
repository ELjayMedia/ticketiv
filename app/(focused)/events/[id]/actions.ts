"use server"

import { notFound, redirect } from "next/navigation"
import { ensureCheckoutIdentity } from "@/lib/auth/checkout-identity"
import { getPublicEventBySlug } from "@/lib/adapters/events"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { deriveEventLifecycle } from "@/lib/events/lifecycle"
import { eventTimeZone } from "@/lib/format"
import { loadCheckoutAvailability } from "@/lib/checkout/availability"
import { cartQuantity, clampCart, parseCartParam, serializeCart } from "@/lib/checkout/cart"
import {
  mapCheckoutTicketType,
  type CheckoutTicketTypeProp,
} from "@/lib/mappers/checkout"

function redirectToLogin(eventSlug: string): never {
  const from = `/events/${encodeURIComponent(eventSlug)}`
  redirect(`/login?from=${encodeURIComponent(from)}`)
}

export interface TicketPickerDay {
  id: string
  label: string
  startsAt: string
}

export interface TicketPickerData {
  ticketTypes: CheckoutTicketTypeProp[]
  dayByTicketType: Record<string, TicketPickerDay>
}

/**
 * Fresh availability for the ticket picker. Called when the picker opens so
 * remaining stock and limits are live rather than the event page's ISR copy.
 */
export async function loadTicketPickerAction(eventSlug: string): Promise<TicketPickerData | null> {
  const event = await getPublicEventBySlug(eventSlug)
  if (!event?.id) return null
  const { ticketTypes } = await loadCheckoutAvailability(event.id)
  if (!ticketTypes.length) return { ticketTypes: [], dayByTicketType: {} }
  const supabase = await createServerSupabaseClient()
  if (!supabase) return null

  const { data: links, error: scopeError } = await supabase.from("ticket_types")
    .select("id,admission_date_id").eq("event_id", event.id).not("admission_date_id", "is", null)
    .overrideTypes<Array<{ id: string; admission_date_id: string }>, { merge: false }>()
  if (scopeError) return null
  const scopes = links ?? []
  const selected = new Set(ticketTypes.map((type) => type.id))
  const visibleScopes = scopes.filter((link) => selected.has(link.id))
  if (!visibleScopes.length) return { ticketTypes: ticketTypes.map(mapCheckoutTicketType), dayByTicketType: {} }

  const [{ data: dates, error: datesError }, { data: eventRow, error: eventError }] = await Promise.all([
    supabase.from("event_dates").select("id,starts_at,ends_at")
      .eq("event_id", event.id).in("id", [...new Set(visibleScopes.map((s) => s.admission_date_id))]),
    supabase.from("events").select("tz").eq("id", event.id).maybeSingle(),
  ])
  if (datesError || eventError) return null

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: eventTimeZone(eventRow?.tz, event.venue_tz), weekday: "short", day: "numeric", month: "short",
  })
  const dateById = new Map((dates ?? []).map((row) => [row.id, row]))
  const scopedIds = new Set(visibleScopes.map((s) => s.id))
  const dayByTicketType: Record<string, TicketPickerDay> = {}
  for (const scope of visibleScopes) {
    const date = dateById.get(scope.admission_date_id)
    if (!date || Date.parse(date.ends_at) <= Date.now()) continue
    dayByTicketType[scope.id] = { id: date.id, label: formatter.format(new Date(date.starts_at)), startsAt: date.starts_at }
  }
  return {
    ticketTypes: ticketTypes.filter((type) => !scopedIds.has(type.id) || dayByTicketType[type.id]).map(mapCheckoutTicketType),
    dayByTicketType,
  }
}

function pickerUrl(eventSlug: string, cart: string, flag?: string): string {
  const params = new URLSearchParams({ tickets: "1" })
  if (cart) params.set("items", cart)
  if (flag) params.set(flag, "1")
  return `/events/${eventSlug}?${params.toString()}`
}

/**
 * Ticket picker "Check out": validate the cart against live availability,
 * create one seat hold for its total quantity, and open checkout carrying
 * the cart in `items`. Guests get an anonymous checkout identity — signing
 * in is never required to buy.
 *
 * seat_holds is a checkout countdown, not an inventory reservation (stock is
 * reserved by the pending order's items), so one hold covers a cart spanning
 * several ticket types. ticket_type_id is only set for single-type carts.
 */
export async function createSeatHoldAction(formData: FormData) {
  const eventSlug = (formData.get("eventSlug") as string | null)?.trim()
  if (!eventSlug) notFound()

  // Legacy single-type form (ticketTypeId + quantity) still maps to a cart.
  const legacyTypeId = (formData.get("ticketTypeId") as string | null)?.trim()
  const requested = parseCartParam(
    (formData.get("items") as string | null) ??
      (legacyTypeId ? `${legacyTypeId}:${Math.max(1, Number(formData.get("quantity") ?? 1))}` : null),
  )

  // Resolve slug → UUID using the same adapter the event detail page uses,
  // so we get consistent view-based access (v_event_public) regardless of
  // the caller's auth state.
  const event = await getPublicEventBySlug(eventSlug)
  if (!event?.id) notFound()

  const lifecycle = deriveEventLifecycle({
    status: event.status,
    eventStartsAt: event.starts_at,
    eventEndsAt: event.event_ends_at,
  })
  if (lifecycle === "ended" || lifecycle === "cancelled") {
    redirect(`/events/${eventSlug}?${lifecycle}=1`)
  }

  const { ticketTypes } = await loadCheckoutAvailability(event.id)
  const cart = clampCart(requested, ticketTypes.map(mapCheckoutTicketType))
  if (cart.length === 0) redirect(pickerUrl(eventSlug, serializeCart(requested), "unavailable"))
  const items = serializeCart(cart)

  // The hardened hold RPC requires auth.uid(). Reuse the cookie-backed client
  // that establishes an anonymous checkout identity for signed-out buyers so
  // both guest and signed-in holds retain their buyer attribution.
  const supabase = createServerSupabaseClient()
  if (!supabase) redirectToLogin(eventSlug)

  const identity = await ensureCheckoutIdentity(supabase)
  if (!identity) redirectToLogin(eventSlug)

  const { data: holdCode, error } = await (supabase.rpc as any)("fn_create_seat_hold", {
    p_event_id: event.id,
    p_quantity: cartQuantity(cart),
    p_ticket_type_id: cart.length === 1 ? cart[0].ticketTypeId : null,
  })

  if (error || !holdCode) {
    console.error("[createSeatHold] failed", error)
    redirect(pickerUrl(eventSlug, items, "hold_failed"))
  }

  redirect(`/events/${eventSlug}/checkout?${new URLSearchParams({ hold: holdCode, items }).toString()}`)
}
