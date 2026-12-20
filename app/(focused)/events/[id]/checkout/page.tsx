import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { FreeClaimForm } from "@/components/quiet/screens/checkout/free-claim-form";
import { isComplimentaryCart, isFreeClaimPilotEvent } from "@/lib/checkout/free-claim";
import { MobileCheckout } from "@/components/quiet/screens/checkout/mobile-checkout";
import { DesktopCheckout } from "@/components/quiet/screens/checkout/desktop-checkout";
import { CheckoutProviderBridge } from "@/components/quiet/screens/checkout/checkout-provider-bridge";
import { PaySeparatelyNotice } from "@/components/quiet/screens/checkout/pay-separately-notice";
import { CheckoutStartTracker } from "@/components/analytics/buyer-funnel";
import { getPublicEventBySlug } from "@/lib/adapters/events";
import {
  mapCheckoutCartLines,
  mapCheckoutEvent,
  mapCheckoutTicketType,
} from "@/lib/mappers/checkout";
import { loadCheckoutAvailability } from "@/lib/checkout/availability";
import { clampCart, parseCartParam, serializeCart, ticketSelectionHref, type CartLine } from "@/lib/checkout/cart";
import { getEffectivePaymentMethodsForEvent, getTicketTypePaymentMethods } from "@/lib/payments/availability";
import {
  createPaymentChannelUnavailableError,
  reportPaymentChannelUnavailable,
} from "@/lib/payments/errors";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { isPhoneTicketDeliveryAvailable } from "@/lib/notifications/phone-delivery";
import { createAdminClient } from "@/lib/supabase/admin";
import { deriveEventLifecycle } from "@/lib/events/lifecycle";

/**
 * `/events/[id]/checkout`
 *
 * `[id]` is the event slug. The cart arrives from the ticket picker as
 * `?hold=…&items=typeId:qty,…`; it is re-clamped against live availability
 * here and handed to the screens as priced lines. Editing tickets goes back
 * to the picker (`/events/[id]?tickets=1&items=…`) rather than re-picking
 * inside checkout. Legacy `?tt=&qty=` links still resolve to a cart.
 */
export const metadata = { title: "Checkout" };
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export default async function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ hold?: string; items?: string; tt?: string; qty?: string }>;
}) {
  const { id } = await params;
  const { hold: holdCode, items: itemsParam, tt, qty } = await searchParams;
  const suppliedItems = parseCartParam(itemsParam);
  const suppliedCart = suppliedItems.length > 0
    ? suppliedItems
    : tt ? parseCartParam(`${tt}:${Math.max(1, Number(qty) || 1)}`) : [];

  const supabase = await createServerSupabaseClient();

  // Resolve slug → UUID
  const { data: eventRow } = supabase
    ? await supabase.from("events").select("id").eq("slug", id).maybeSingle()
    : { data: null };
  if (!eventRow?.id) redirect("/browse");

  const eventUuidFromSlug = eventRow.id;

  // Validate the hold when a code is present. The Get Tickets button creates a
  // hold via fn_create_seat_hold and appends ?hold= to this URL. Callers without
  // a hold code (e.g. hold creation failure) fall through with holdSeconds = 0.
  // Admin client is required because seat_holds has no SELECT RLS policy.
  let holdSeconds = 0;
  let holdCart: CartLine[] = [];
  if (holdCode) {
    const admin = createAdminClient();
    const { data: hold } = await admin
      .from("seat_holds")
      .select("id, expires_at, ticket_type_id, quantity")
      .eq("hold_code", holdCode)
      .eq("event_id", eventUuidFromSlug)
      .eq("status", "active")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    if (!hold) redirect(ticketSelectionHref(id, suppliedCart, true));

    holdSeconds = Math.max(
      0,
      Math.floor((new Date(hold.expires_at ?? "").getTime() - Date.now()) / 1000),
    );
    if (hold.ticket_type_id) {
      holdCart = [{ ticketTypeId: hold.ticket_type_id, quantity: hold.quantity }];
    }
  }

  const row = await getPublicEventBySlug(id);
  if (!row) notFound();
  const lifecycle = deriveEventLifecycle({
    status: row.status,
    eventStartsAt: row.starts_at,
    eventEndsAt: row.event_ends_at,
  });
  if (lifecycle === "ended" || lifecycle === "cancelled") {
    redirect(`/events/${id}?${lifecycle}=1`);
  }

  const sharedProps = mapCheckoutEvent(row);
  const { ticketTypes } = await loadCheckoutAvailability(row.id);

  // Prefill the buyer-email field when the buyer is already signed in (and
  // their account carries a real address — not an anonymous guest from a
  // previous visit). Empty otherwise; the UI collects it from guests.
  const {
    data: { user },
  } = supabase ? await supabase.auth.getUser() : { data: { user: null } };
  const defaultBuyerEmail = user?.email ?? "";

  const mappedTypes = ticketTypes.map(mapCheckoutTicketType);
  const requestedCart = suppliedCart.length > 0 ? suppliedCart : holdCart;
  const cart = clampCart(requestedCart, mappedTypes);
  // Nothing (left) to buy — send the buyer back to the picker with whatever
  // they had, so they can choose again instead of paying for nothing.
  if (cart.length === 0) {
    const pickerParams = new URLSearchParams({ tickets: "1" });
    if (requestedCart.length > 0) {
      pickerParams.set("items", serializeCart(requestedCart));
      pickerParams.set("unavailable", "1");
    }
    redirect(`/events/${id}?${pickerParams.toString()}`);
  }
  const cartLines = mapCheckoutCartLines(cart, mappedTypes);
  // Tickets can go to a cellphone (WhatsApp / SMS) instead of an email when
  // a phone channel is configured. Signed-in buyers get their saved number.
  const [phoneDelivery, defaultBuyerPhone] = await Promise.all([
    isPhoneTicketDeliveryAvailable(),
    user && supabase
      ? // The saved number lives in the owner-only private profile, which the
        // generated types don't cover yet.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (supabase.from as any)("user_private_profiles")
          .select("phone")
          .eq("user_id", user.id)
          .maybeSingle()
          .then(({ data }: { data: { phone?: string | null } | null }) => data?.phone ?? "")
      : Promise.resolve(""),
  ]);
  if (isFreeClaimPilotEvent(row.id) && isComplimentaryCart(cartLines)) {
    return (
      <FreeClaimForm
        eventId={row.id}
        lines={cartLines}
        editTicketsHref={ticketSelectionHref(id, cart)}
        defaultBuyerEmail={defaultBuyerEmail}
        defaultBuyerPhone={defaultBuyerPhone}
        phoneDelivery={phoneDelivery}
      />
    );
  }

  // Only methods every ticket in the cart accepts. Organisers can limit a
  // ticket type to specific methods; by default each accepts all of them.
  const paymentMethods = await getEffectivePaymentMethodsForEvent(
    row.id,
    cart.map((line) => line.ticketTypeId),
  );
  const editTicketsHref = ticketSelectionHref(id, cart);

  // The tickets each have methods but share none: say which ticket takes
  // which method instead of a generic "checkout paused".
  if (paymentMethods.length === 0 && cart.length > 1) {
    const perTicket = await getTicketTypePaymentMethods(row.id);
    const inCart = perTicket.filter((t) => cart.some((line) => line.ticketTypeId === t.id));
    if (inCart.every((t) => t.methods.length > 0)) {
      return (
        <PaySeparatelyNotice
          editTicketsHref={editTicketsHref}
          tickets={inCart.map((t) => {
            const line = cart.find((l) => l.ticketTypeId === t.id)!;
            return {
              id: t.id,
              name: t.name,
              quantity: line.quantity,
              methods: t.methods.map((m) => m.label),
              href: ticketSelectionHref(id, [line]),
            };
          })}
        />
      );
    }
  }

  if (paymentMethods.length === 0) {
    const unavailable = createPaymentChannelUnavailableError("no_matching_route", {
      eventId: row.id,
      eventSlug: row.slug,
    });
    reportPaymentChannelUnavailable(unavailable);
    return (
      <>
        <CheckoutStartTracker
          eventId={row.id}
          eventSlug={row.slug}
          ticketTypeCount={mappedTypes.length}
          hasHold={Boolean(holdCode)}
        />
        <main className="flex min-h-dvh items-center justify-center bg-bg px-5 py-12">
          <div className="w-full max-w-lg rounded-[var(--radius-lg)] border border-line bg-surface p-6 text-center">
            <p className="font-mono text-[11px] font-semibold uppercase text-danger">Checkout paused</p>
            <h1 className="mt-2 text-[24px] font-semibold tracking-[-0.03em]">No active payment method</h1>
            <p className="mt-3 text-[14px] leading-6 text-ink-3">
              Ticket sales for this event are temporarily unavailable because the organizer has not enabled an operational Ticketiv-supported payment method.
            </p>
            <p className="mt-2 font-mono text-[11px] text-ink-3">Reference: {unavailable.correlationId}</p>
            <div className="mt-5 flex justify-center gap-2">
              <Link href={`/events/${id}`} className="rounded-md border border-line-2 px-4 py-2 text-[13px] font-semibold hover:bg-bg">
                Back to event
              </Link>
              <Link href="/support" className="rounded-md bg-accent px-4 py-2 text-[13px] font-semibold text-white hover:opacity-90">
                Contact support
              </Link>
            </div>
          </div>
        </main>
      </>
    );
  }

  return (
    <>
      <CheckoutStartTracker
        eventId={row.id}
        eventSlug={row.slug}
        ticketTypeCount={mappedTypes.length}
        hasHold={Boolean(holdCode)}
      />
      <div className="h-dvh md:hidden">
        <CheckoutProviderBridge
          methods={paymentMethods}
          eventId={row.id}
          eventSlug={row.slug}
        >
          <MobileCheckout
            {...sharedProps}
            eventUuid={row.id}
            lines={cartLines}
            editTicketsHref={editTicketsHref}
            paymentMethods={paymentMethods}
            holdSeconds={holdSeconds}
            defaultBuyerEmail={defaultBuyerEmail}
            defaultBuyerPhone={defaultBuyerPhone}
            phoneDelivery={phoneDelivery}
          />
        </CheckoutProviderBridge>
      </div>
      <div className="hidden md:block">
        <CheckoutProviderBridge
          methods={paymentMethods}
          eventId={row.id}
          eventSlug={row.slug}
          showDesktopPicker
        >
          <DesktopCheckout
            {...sharedProps}
            eventUuid={row.id}
            lines={cartLines}
            editTicketsHref={editTicketsHref}
            holdSeconds={holdSeconds}
            defaultBuyerEmail={defaultBuyerEmail}
            defaultBuyerPhone={defaultBuyerPhone}
            phoneDelivery={phoneDelivery}
          />
        </CheckoutProviderBridge>
      </div>
    </>
  );
}
