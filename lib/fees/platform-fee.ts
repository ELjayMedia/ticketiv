/**
 * Ticketiv's platform fee: one platform-wide rate, a percentage of each
 * ticket's price plus an optional fixed amount per ticket, never less than a
 * minimum per ticket (TICK-539: E2.50, set by the owner on 22 Dec 2026). It is
 * taken from the organizer's payout; buyers pay only the ticket price.
 *
 * The database is the source of truth (public.platform_fee_settings and the
 * order trigger app.recompute_order_totals). This module mirrors that math
 * so the super-admin preview and the organizer's pricing page quote exactly
 * what will be deducted:
 *   fee per ticket = min(price, max(round(price × percent_bps / 10000) + fixed, minimum))
 *   free tickets pay nothing.
 *
 * Client-safe: no server imports.
 */

import { formatPrice, type Currency } from "@/lib/format";

export interface PlatformFeeRate {
  percentBps: number;
  fixedPerTicketCents: number;
  /** TICK-539: the least Ticketiv takes on a paid ticket (still capped at its price). */
  minPerTicketCents: number;
  currency: Currency;
}

export const NO_PLATFORM_FEE: PlatformFeeRate = {
  percentBps: 0,
  fixedPerTicketCents: 0,
  minPerTicketCents: 0,
  currency: "SZL",
};

/** The fee on one ticket of the given price, in minor units. */
export function ticketFeeCents(priceCents: number, rate: PlatformFeeRate): number {
  if (!Number.isFinite(priceCents) || priceCents <= 0) return 0;
  const percentPart = Math.round((priceCents * rate.percentBps) / 10000);
  const beforeMinimum = percentPart + rate.fixedPerTicketCents;
  return Math.min(priceCents, Math.max(beforeMinimum, rate.minPerTicketCents ?? 0));
}

/** What the organizer receives for one ticket after the platform fee. */
export function organizerNetPerTicketCents(priceCents: number, rate: PlatformFeeRate): number {
  return Math.max(0, priceCents - ticketFeeCents(priceCents, rate));
}

export function formatPercentBps(bps: number): string {
  const pct = bps / 100;
  return `${Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(2).replace(/0$/, "")}%`;
}

/**
 * "5% + E2.00 per ticket (min E2.50)", "5% per ticket", "E2.50 per ticket"
 * or "No fee".
 */
export function formatPlatformFeeRate(rate: PlatformFeeRate): string {
  const parts: string[] = [];
  if (rate.percentBps > 0) parts.push(formatPercentBps(rate.percentBps));
  if (rate.fixedPerTicketCents > 0) {
    parts.push(formatPrice(rate.fixedPerTicketCents, rate.currency, { decimals: true }));
  }
  const minimum = rate.minPerTicketCents ?? 0;
  const minimumText = formatPrice(minimum, rate.currency, { decimals: true });

  if (!parts.length) return minimum > 0 ? `${minimumText} per ticket` : "No fee";
  const base = `${parts.join(" + ")} per ticket`;
  // A minimum that never bites (at or below the fixed part) is not worth showing.
  return minimum > rate.fixedPerTicketCents ? `${base} (min ${minimumText})` : base;
}

/** Row shape of public.platform_fee_settings → rate. */
export function rateFromSettingRow(
  row:
    | { percent_bps: number; fixed_per_ticket_cents: number; min_per_ticket_cents?: number | null; currency: string }
    | null
    | undefined,
): PlatformFeeRate {
  if (!row) return NO_PLATFORM_FEE;
  return {
    percentBps: row.percent_bps,
    fixedPerTicketCents: row.fixed_per_ticket_cents,
    minPerTicketCents: row.min_per_ticket_cents ?? 0,
    currency: (row.currency as Currency) ?? "SZL",
  };
}
