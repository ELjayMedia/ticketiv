/**
 * TICK-529: the three fan refund rules shown on every event page and on the
 * ticket itself, decided by the owner on 22 Dec 2026 (Ticketiv learning
 * session) and in line with the cancellation rules in TICK-540:
 *   - Cancelled event: full refund of the ticket price. Ticketiv's fee is
 *     taken from the organiser's payout, so the fan gets back what they paid.
 *   - Postponed event: the ticket stays valid for the new date, with a short
 *     window to ask for a refund instead.
 *   - Fan doesn't attend: no refund.
 *
 * The full wording lives on /refund-policy (draft for local counsel review,
 * TICK-531). Keep these lines short: they show on small phone screens.
 */

export interface FanRefundRule {
  key: "cancelled" | "postponed" | "no_show";
  title: string;
  body: string;
}

export const FAN_REFUND_RULES: readonly FanRefundRule[] = [
  {
    key: "cancelled",
    title: "Event cancelled",
    body: "You get the full ticket price back.",
  },
  {
    key: "postponed",
    title: "Event postponed",
    body: "Your ticket stays valid for the new date. If you can't make it, you can ask for a refund within the window we announce.",
  },
  {
    key: "no_show",
    title: "You can't attend",
    body: "Tickets aren't refunded if you don't attend. Where the organiser allows it, you can transfer your ticket before the event.",
  },
] as const;

export const FAN_REFUND_POLICY_HREF = "/refund-policy";
