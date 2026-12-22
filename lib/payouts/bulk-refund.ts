import "server-only"

import { isRefundFundingShortfallError } from "@/lib/payments/refund-funding"
import { initiateRefund } from "@/lib/payments/refunds"
import type { BulkRefundOutcome } from "@/lib/payouts/hold-policy"

/**
 * TICK-540 owner answer 5: send the refunds prepared for a cancelled event
 * one at a time, through initiateRefund, so each held-money check sees the
 * money the previous ones used. A refund the promoter's held money does not
 * cover throws before anything is sent; it is counted as held (its shortfall
 * is already recorded for the owner) and the run carries on.
 */
export async function dispatchBulkRefunds(
  refundIds: string[],
  initiate: (refundId: string) => Promise<unknown> = initiateRefund,
): Promise<BulkRefundOutcome> {
  const outcome: BulkRefundOutcome = { sent: 0, held: 0, failed: 0, heldCents: 0, errors: [] }
  for (const refundId of refundIds) {
    try {
      await initiate(refundId)
      outcome.sent += 1
    } catch (error) {
      if (isRefundFundingShortfallError(error)) {
        outcome.held += 1
        outcome.heldCents += error.check.shortfallCents
      } else {
        outcome.failed += 1
        outcome.errors.push(error instanceof Error ? error.message : String(error))
      }
    }
  }
  if (outcome.errors.length) console.error("[payout-holds] bulk refund provider errors:", outcome.errors)
  return outcome
}
