/**
 * TICK-350: Ticketiv's flat payout fee (E35 at launch), taken from each
 * organiser payout. The organiser's balance goes down by the amount they
 * request; they receive that amount less the fee. Client-safe: no server
 * imports.
 */

/** What the organiser will receive, shown before they confirm. */
export function payoutBreakdown(amountMinor: number, payoutFeeMinor: number) {
  const fee = Math.max(0, Math.trunc(payoutFeeMinor))
  return { amountMinor, feeMinor: fee, receiveMinor: Math.max(0, amountMinor - fee) }
}
