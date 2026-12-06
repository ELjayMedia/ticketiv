"use client";

import * as React from "react";
import Link from "next/link";
import { useFormStatus } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/quiet/ui/icon";
import { QuantityStepper } from "@/components/quiet/ui/form";
import { Modal, ModalContent } from "@/components/quiet/ui/modal";
import { trackBuyerFunnel } from "@/components/analytics/buyer-funnel";
import {
  createSeatHoldAction,
  loadTicketPickerAction,
  type TicketPickerData,
} from "@/app/(focused)/events/[id]/actions";
import {
  MAX_CART_QUANTITY,
  cartQuantity,
  clampCart,
  parseCartParam,
  serializeCart,
  ticketTypeLimit,
  type CartLine,
} from "@/lib/checkout/cart";
import { formatPrice, formatScarcityLabel } from "@/lib/format";

// Both layouts use the same live ticket selection and seat-hold form.
type Notice = "unavailable" | "hold_failed" | null;
const EMPTY_CART: CartLine[] = [];

interface InlineRequest {
  cart: CartLine[];
  notice: Notice;
  revision: number;
}

interface TicketPickerContextValue {
  open: (ticketTypeId?: string | null) => void;
  eventSlug: string;
  eventUuid: string;
  inlineRequest: InlineRequest | null;
  registerInline: (target: HTMLElement | null) => void;
  jumpToInline: () => void;
}

function focusTicketSection(target: HTMLElement) {
  target.querySelector("h2")?.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start" });
}

const TicketPickerContext = React.createContext<TicketPickerContextValue | null>(null);

export function useTicketPicker(): TicketPickerContextValue {
  const ctx = React.useContext(TicketPickerContext);
  if (!ctx) throw new Error("useTicketPicker must be used inside <TicketPickerProvider>");
  return ctx;
}

export function TicketPickerProvider({
  eventSlug,
  eventUuid,
  eventTitle,
  eventWhenLabel,
  children,
}: {
  eventSlug: string;
  eventUuid: string;
  eventTitle: string;
  eventWhenLabel: string;
  children: React.ReactNode;
}) {
  const [isOpen, setIsOpen] = React.useState(false);
  const [initialCart, setInitialCart] = React.useState<CartLine[]>([]);
  const [preselectId, setPreselectId] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<Notice>(null);

  const inlineTarget = React.useRef<HTMLElement | null>(null);
  const [inlineRequest, setInlineRequest] = React.useState<InlineRequest | null>(null);
  const registerInline = React.useCallback((target: HTMLElement | null) => {
    inlineTarget.current = target;
  }, []);
  const jumpToInline = React.useCallback(() => {
    const target = inlineTarget.current;
    if (!target) return;
    // Preserve any selections when returning to the section.
    setInlineRequest((request) => request ?? { cart: EMPTY_CART, notice: null, revision: 0 });
    focusTicketSection(target);
  }, []);

  const openFromLink = React.useCallback((cart: CartLine[], linkNotice: Notice) => {
    const target = inlineTarget.current;
    if (target?.getClientRects().length) {
      setInlineRequest((request) => ({ cart, notice: linkNotice, revision: (request?.revision ?? 0) + 1 }));
      focusTicketSection(target);
      return;
    }
    setInitialCart(cart);
    setPreselectId(null);
    setNotice(linkNotice);
    setIsOpen(true);
  }, []);

  const open = React.useCallback(
    (ticketTypeId?: string | null) => {
      setInitialCart([]);
      setPreselectId(ticketTypeId ?? null);
      setNotice(null);
      setIsOpen(true);
      trackBuyerFunnel("ticket_picker_open", {
        event_id: eventUuid,
        event_slug: eventSlug,
        ticket_type_id: ticketTypeId ?? null,
      });
    },
    [eventSlug, eventUuid],
  );

  const value = React.useMemo(
    () => ({ open, eventSlug, eventUuid, inlineRequest, registerInline, jumpToInline }),
    [open, eventSlug, eventUuid, inlineRequest, registerInline, jumpToInline],
  );

  return (
    <TicketPickerContext.Provider value={value}>
      {children}
      <React.Suspense fallback={null}>
        <TicketPickerDeepLink onOpen={openFromLink} />
      </React.Suspense>
      <Modal open={isOpen} onOpenChange={setIsOpen}>
        {isOpen && (
          <TicketSelection
            surface="dialog"
            eventSlug={eventSlug}
            eventUuid={eventUuid}
            eventTitle={eventTitle}
            eventWhenLabel={eventWhenLabel}
            initialCart={initialCart}
            preselectId={preselectId}
            notice={notice}
          />
        )}
      </Modal>
    </TicketPickerContext.Provider>
  );
}

/**
 * `?tickets=1[&items=…][&hold_failed=1|&unavailable=1]` opens the picker once,
 * then the flags are dropped from the URL so a refresh or share doesn't keep
 * re-opening it. Isolated (and Suspense-wrapped by the provider) so reading
 * search params doesn't opt the ISR event page into client rendering.
 */
function TicketPickerDeepLink({ onOpen }: { onOpen: (cart: CartLine[], notice: Notice) => void }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const query = searchParams?.toString() ?? "";
  const handledQuery = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (searchParams?.get("tickets") !== "1" || handledQuery.current === query) return;
    handledQuery.current = query;
    onOpen(
      parseCartParam(searchParams.get("items")),
      searchParams.get("hold_failed") === "1"
        ? "hold_failed"
        : searchParams.get("unavailable") === "1"
          ? "unavailable"
          : null,
    );
    const next = new URLSearchParams(searchParams.toString());
    for (const key of ["tickets", "items", "hold_failed", "unavailable"]) next.delete(key);
    const qs = next.toString();
    router.replace((qs ? `${pathname}?${qs}` : pathname) as "/", { scroll: false });
  }, [query, searchParams, pathname, router, onOpen]);

  return null;
}

const NOTICE_COPY: Record<Exclude<Notice, null>, string> = {
  unavailable: "Those tickets are no longer available. Pick again below.",
  hold_failed: "We couldn't reserve your tickets. Please try again.",
};

export function InlineTicketPicker({
  children,
  onVisibleChange,
}: {
  children?: React.ReactNode;
  onVisibleChange: (visible: boolean) => void;
}) {
  const { eventSlug, eventUuid, inlineRequest, registerInline, jumpToInline } = useTicketPicker();
  const section = React.useRef<HTMLElement | null>(null);
  const [visibleOnce, setVisibleOnce] = React.useState(false);
  const headingId = React.useId();
  const active = visibleOnce || inlineRequest !== null;
  const tracked = React.useRef(false);
  const bindSection = React.useCallback((target: HTMLElement | null) => {
    section.current = target;
    registerInline(target);
  }, [registerInline]);

  React.useEffect(() => {
    if (!section.current || typeof IntersectionObserver === "undefined") return;
    // The desktop tree mounts alongside mobile. Do not fetch availability
    // for the CSS-hidden mobile picker on desktop.
    const observer = new IntersectionObserver(([entry]) => {
      onVisibleChange(entry.isIntersecting);
      if (entry.isIntersecting) setVisibleOnce(true);
    });
    observer.observe(section.current);
    return () => observer.disconnect();
  }, [onVisibleChange]);

  React.useEffect(() => {
    if (!active || tracked.current) return;
    tracked.current = true;
    trackBuyerFunnel("ticket_picker_open", {
      event_id: eventUuid,
      event_slug: eventSlug,
      ticket_type_id: null,
      surface: "inline_ticket_picker",
    });
  }, [active, eventSlug, eventUuid]);

  return (
    <section ref={bindSection} id="event-tickets" aria-labelledby={headingId} className="px-5 pt-5">
      <h2 id={headingId} tabIndex={-1} className="mb-3 text-h3">Tickets</h2>
      {children}
      {active ? (
        <TicketSelection
          key={`${eventSlug}:${inlineRequest?.revision ?? 0}`}
          eventSlug={eventSlug}
          eventUuid={eventUuid}
          initialCart={inlineRequest?.cart ?? EMPTY_CART}
          preselectId={null}
          notice={inlineRequest?.notice ?? null}
          surface="inline"
        />
      ) : (
        // Also works as a fallback for browsers without IntersectionObserver.
        <button type="button" onClick={jumpToInline} className="text-[14px] font-semibold text-accent">
          Choose tickets
        </button>
      )}
    </section>
  );
}

function TicketSelection({
  eventSlug,
  eventUuid,
  initialCart,
  preselectId,
  notice,
  surface,
  eventTitle,
  eventWhenLabel,
}: {
  eventSlug: string;
  eventUuid: string;
  initialCart: CartLine[];
  preselectId: string | null;
  notice: Notice;
} & (
  | { surface: "inline"; eventTitle?: never; eventWhenLabel?: never }
  | { surface: "dialog"; eventTitle: string; eventWhenLabel: string }
)) {
  const [data, setData] = React.useState<TicketPickerData | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [quantities, setQuantities] = React.useState<Record<string, number>>({});
  const [selectedDay, setSelectedDay] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    loadTicketPickerAction(eventSlug)
      .then((result) => {
        if (cancelled) return;
        if (!result) {
          setLoadFailed(true);
          return;
        }
        setData(result);
        const preselectedType = preselectId ? result.ticketTypes.find((type) => type.id === preselectId) : undefined;
        const preselectedDay = preselectedType ? result.dayByTicketType[preselectedType.id] : undefined;
        setSelectedDay(preselectedType ? preselectedDay?.id ?? "general" : null);
        // Seed the cart: a deep-linked cart wins, else the type the buyer
        // tapped on the event page, else a lone on-sale type at qty 1.
        const sellable = result.ticketTypes.filter((t) => ticketTypeLimit(t) !== 0);
        const seed: CartLine[] =
          initialCart.length > 0
            ? initialCart
            : preselectedType && !preselectedDay
              ? [{ ticketTypeId: preselectedType.id, quantity: 1 }]
              : surface === "dialog" && sellable.length === 1 && !result.dayByTicketType[sellable[0].id]
                ? [{ ticketTypeId: sellable[0].id, quantity: 1 }]
                : [];
        setQuantities(
          Object.fromEntries(
            clampCart(seed, result.ticketTypes).map((l) => [l.ticketTypeId, l.quantity]),
          ),
        );
      })
      .catch(() => !cancelled && setLoadFailed(true));
    return () => {
      cancelled = true;
    };
  }, [eventSlug, initialCart, preselectId, surface, attempt]);

  const types = data?.ticketTypes ?? [];
  const dayByType = data?.dayByTicketType;
  const scopedDays = [...new Map(Object.values(dayByType ?? {}).map((day) => [day.id, day])).values()]
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const hasGeneralTickets = types.some((type) => !dayByType?.[type.id]);
  const visibleTypes = !scopedDays.length
    ? types
    : types.filter((type) => (dayByType?.[type.id]?.id ?? "general") === selectedDay);
  const cart = types
    .map((t) => ({ ticketTypeId: t.id, quantity: quantities[t.id] ?? 0 }))
    .filter((l) => l.quantity > 0);
  const totalQty = cartQuantity(cart);
  const currency = types[0]?.currency ?? "SZL";
  const subtotal = types.reduce((sum, t) => sum + t.priceMinor * (quantities[t.id] ?? 0), 0);
  // Buyers are charged the ticket subtotal (see lib/checkout/pricing.ts).
  const total = subtotal;
  const noneAvailable = visibleTypes.length > 0 && visibleTypes.every((t) => ticketTypeLimit(t) === 0);
  const soldOut = types.length > 0 && types.every((t) => t.remaining === 0);
  const cheapest = surface === "inline"
    ? types.reduce<(typeof types)[number] | null>((best, ticket) =>
        ticketTypeLimit(ticket) !== 0 && (best === null || ticket.priceMinor < best.priceMinor) ? ticket : best, null)
    : null;

  const footer = (
    <form
      action={createSeatHoldAction}
      onSubmit={() =>
        trackBuyerFunnel("add_to_checkout", {
          event_id: eventUuid,
          event_slug: eventSlug,
          ticket_type_id: cart.length === 1 ? cart[0].ticketTypeId : null,
          quantity: totalQty,
          line_count: cart.length,
          surface: surface === "inline" ? "inline_ticket_picker" : "ticket_picker",
        })
      }
      className={
        surface === "inline"
          ? "mt-3 rounded-[var(--radius-md)] border border-line bg-surface p-3"
          : "border-t border-line bg-surface px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3"
      }
    >
      <input type="hidden" name="eventSlug" value={eventSlug} />
      <input type="hidden" name="items" value={serializeCart(cart)} />
      <div aria-live="polite" aria-atomic="true">
        {totalQty > 0 && (
          <div className="mb-3 flex flex-col gap-0.5">
            {scopedDays.length > 0 && (
              <ul aria-label="Selected tickets" className="mb-2 space-y-1 text-sm">
                {cart.map((line) => {
                  const type = types.find((item) => item.id === line.ticketTypeId);
                  const day = dayByType?.[line.ticketTypeId];
                  return <li key={line.ticketTypeId}>{line.quantity} × {type?.name}{day ? ` · ${day.label} only` : ""}</li>;
                })}
              </ul>
            )}
            <div className="flex items-center">
              <span className="flex-1 text-[14px] font-semibold">
                Total · {totalQty} ticket{totalQty === 1 ? "" : "s"}
              </span>
              <span className="font-mono text-[18px] font-semibold tabular-nums">{formatPrice(total, currency)}</span>
            </div>
          </div>
        )}
      </div>
      <CheckoutButton disabled={totalQty === 0} />
      <p className="mt-2 text-center font-mono text-[11px] text-ink-3">
        No account needed · tickets are emailed to you
      </p>
    </form>
  );

  const selection = (
    <>
      {notice && (
        <div role="alert" className="mb-4 flex items-center gap-2 rounded-[var(--radius-md)] border border-danger/40 bg-danger-soft px-3 py-2.5 text-[13px] font-semibold text-danger">
          <Icon name="zap" size={15} />
          {NOTICE_COPY[notice]}
        </div>
      )}

      {!data && !loadFailed && (
        <ul className="flex flex-col gap-2" aria-busy="true" aria-label="Loading tickets">
          {[0, 1, 2].map((i) => (
            <li key={i} className="h-[72px] animate-pulse rounded-[var(--radius-md)] border border-line bg-surface-2" />
          ))}
        </ul>
      )}

      {loadFailed && (
        <p role="alert" className="rounded-[var(--radius-md)] border border-line bg-surface-2 px-3 py-4 text-center text-[13px] text-ink-3">
          Tickets couldn&apos;t be loaded.{" "}
          {surface === "inline" ? (
            <button type="button" className="font-semibold text-accent underline" onClick={() => {
              setLoadFailed(false);
              setAttempt((value) => value + 1);
            }}>Try again</button>
          ) : "Close this and try again."}
        </p>
      )}

      {data && types.length === 0 && (
        <p className="rounded-[var(--radius-md)] border border-line bg-surface-2 px-3 py-4 text-center text-[13px] text-ink-3">
          No tickets are on sale for this event right now.
        </p>
      )}

      {scopedDays.length > 0 && (
        <fieldset className="mb-3">
          <legend className="mb-2 text-sm font-semibold">Choose a day</legend>
          <div className="flex flex-wrap gap-2">
            {[...scopedDays, ...(hasGeneralTickets ? [{ id: "general", label: "General tickets" }] : [])].map((day) => (
              <button
                key={day.id}
                type="button"
                aria-pressed={selectedDay === day.id}
                onClick={() => setSelectedDay(day.id)}
                className={`rounded-full border px-3 py-2 text-sm ${selectedDay === day.id ? "border-accent bg-accent-soft" : "border-line"}`}
              >
                {day.label}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {noneAvailable && (
        <p className="mb-3 text-[13px] font-semibold text-ink-2">
          {soldOut ? "This event is sold out." : scopedDays.length ? "No tickets are available for this selection." : "No tickets are currently available."}
        </p>
      )}

      <ul className="flex flex-col gap-2">
        {visibleTypes.map((t) => {
          const qty = quantities[t.id] ?? 0;
          const limit = ticketTypeLimit(t);
          const unavailable = limit === 0;
          // A type can grow by whatever cart room remains, up to its own cap.
          const room = MAX_CART_QUANTITY - totalQty + qty;
          const max = Math.min(limit ?? MAX_CART_QUANTITY, room);
          const status =
            t.salesStatus === "paused"
              ? "Sales paused"
              : t.remaining === 0
                ? "Sold out"
                : formatScarcityLabel(t.remaining);
          const capNote = limit != null && !unavailable && qty >= limit && limit !== t.remaining
            ? `Max ${limit} per order`
            : null;
          return (
            <li
              key={t.id}
              className={
                "flex items-center gap-3 rounded-[var(--radius-md)] border p-3.5 transition-colors " +
                (unavailable
                  ? "border-line bg-surface-2 opacity-60"
                  : qty > 0
                    ? "border-accent bg-accent-soft"
                    : "border-line bg-surface")
              }
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-[14px] font-semibold">{t.name}</span>
                <span className={"font-mono text-[13px] tabular-nums " + (unavailable ? "text-ink-3 line-through" : "text-ink-2")}>
                  {formatPrice(t.priceMinor, t.currency)}
                </span>
                {(status || capNote) && (
                  <span className={"mt-0.5 font-mono text-[10px] font-semibold uppercase " + (unavailable ? "text-ink-3" : "text-accent")}>
                    {status ?? capNote}
                  </span>
                )}
              </div>
              {unavailable ? (
                <span className="font-mono text-[11px] font-semibold uppercase text-ink-3">Unavailable</span>
              ) : (
                <QuantityStepper
                  label={`${t.name} quantity`}
                  value={qty}
                  min={0}
                  max={Math.max(qty, max)}
                  onChange={(next) => setQuantities((prev) => ({ ...prev, [t.id]: next }))}
                />
              )}
            </li>
          );
        })}
      </ul>

      {totalQty >= MAX_CART_QUANTITY && (
        <p className="mt-3 font-mono text-[11px] text-ink-3">
          Up to {MAX_CART_QUANTITY} tickets per order.
        </p>
      )}
    </>
  );

  if (surface === "inline") {
    return (
      <>
        {cheapest && (
          <p className="mb-3 text-[13px] text-ink-2">From {formatPrice(cheapest.priceMinor, cheapest.currency)}</p>
        )}
        {selection}
        {soldOut && (
          <Link href={`/waitlist?eventId=${encodeURIComponent(eventUuid)}`} className="mt-2 inline-block font-semibold text-accent underline">
            Join waitlist
          </Link>
        )}
        {data && !noneAvailable && types.length > 0 ? footer : null}
      </>
    );
  }

  return (
    <ModalContent
      title="Tickets"
      description={`Choose tickets for ${eventTitle}`}
      size="lg"
      className="max-md:inset-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none max-md:border-0 md:max-h-[min(720px,calc(100dvh-4rem))]"
      footer={footer}
    >
      <div className="mb-4">
        <p className="text-[15px] font-semibold leading-tight">{eventTitle}</p>
        <p className="mt-0.5 font-mono text-[11px] uppercase text-ink-3">{eventWhenLabel}</p>
      </div>
      {selection}
    </ModalContent>
  );
}

function CheckoutButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={disabled || pending}
      className="flex w-full items-center justify-center gap-2 rounded-[var(--radius-md)] bg-accent px-4 py-3.5 text-[14px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {pending ? "Reserving your tickets…" : disabled ? "Select tickets" : "Check out"}
      {!pending && !disabled && <Icon name="arrowR" size={16} />}
    </button>
  );
}
