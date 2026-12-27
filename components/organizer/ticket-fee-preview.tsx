import { formatPrice } from "@/lib/format"
import {
  formatPlatformFeeRate,
  organizerNetPerTicketCents,
  ticketFeeCents,
  type PlatformFeeRate,
} from "@/lib/fees/platform-fee"

/**
 * TICK-568 — the payout fee Lethu set on 27 Dec 2026 (E35, once per payout).
 * Shown as a note only; the amount actually charged comes from the payout code.
 */
const PAYOUT_FEE_NOTE = "The E35 payout fee is charged once per payout, not per ticket."

/** Parses the price field ("100", "99.5") into cents, or null while it's not a valid price. */
export function priceInputToCents(value: string): number | null {
  if (value.trim() === "") return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

/**
 * TICK-568 — under the ticket price: what the buyer pays, Ticketiv's fee on
 * that ticket and what the organiser receives, from the live fee settings.
 */
export function TicketFeePreview({ price, rate }: { price: string; rate: PlatformFeeRate }) {
  const priceCents = priceInputToCents(price)
  if (priceCents === null) return null

  const hasFee = rate.percentBps > 0 || rate.fixedPerTicketCents > 0 || rate.minPerTicketCents > 0
  const money = (cents: number) => formatPrice(cents, rate.currency, { decimals: true })

  if (priceCents === 0) {
    return (
      <p className="-mt-2 text-[12px] leading-5 text-ink-3" data-testid="ticket-fee-preview">
        Free tickets are never charged a Ticketiv fee.
      </p>
    )
  }

  if (!hasFee) {
    return (
      <p className="-mt-2 text-[12px] leading-5 text-ink-3" data-testid="ticket-fee-preview">
        Buyer pays {money(priceCents)}. Ticketiv takes no fee right now, so you receive {money(priceCents)}.
      </p>
    )
  }

  const fee = ticketFeeCents(priceCents, rate)
  const net = organizerNetPerTicketCents(priceCents, rate)
  return (
    <div className="-mt-2 flex flex-col gap-0.5 text-[12px] leading-5" data-testid="ticket-fee-preview">
      <p className="text-ink-2">
        Buyer pays <span className="font-mono tabular-nums">{money(priceCents)}</span>. Ticketiv fee{" "}
        <span className="font-mono tabular-nums">{money(fee)}</span>. You receive{" "}
        <span className="font-mono tabular-nums font-semibold text-ink">{money(net)}</span>.
      </p>
      <p className="text-ink-3">
        Fee: {formatPlatformFeeRate(rate)}, taken from your payout. {PAYOUT_FEE_NOTE}
      </p>
    </div>
  )
}
