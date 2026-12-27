"use client";

import { useActionState } from "react";
import {
  completeResaleCheckout,
  createResaleCheckout,
} from "@/app/(consumer)/resale/checkout/[listingId]/actions";

interface ResaleCheckoutActionProps {
  listingId: string;
  pendingOrderId?: string | null;
  pendingPaymentId?: string | null;
  /** The buyer has just come back from Paystack. */
  returnedFromPayment?: boolean;
  paymentStatus?: {
    status: string;
    provider: string;
    amountCents: number;
    currency: string;
    isSucceeded: boolean;
  } | null;
}

export function ResaleCheckoutAction({
  listingId,
  pendingOrderId,
  pendingPaymentId,
  returnedFromPayment = false,
  paymentStatus,
}: ResaleCheckoutActionProps) {
  const [createState, createAction, creating] = useActionState(createResaleCheckout, null);
  const [completeState, completeAction, completing] = useActionState(completeResaleCheckout, null);

  const isPaid = paymentStatus?.isSucceeded === true;

  // The action checks the payment with Paystack itself, so a buyer who is back
  // before the webhook can finish here instead of waiting for it.
  if (pendingOrderId && pendingPaymentId && (isPaid || returnedFromPayment)) {
    return (
      <div className="space-y-2">
        <div className="rounded-[var(--radius)] border border-accent bg-accent-soft px-3 py-2 font-mono text-[11px] leading-relaxed text-accent">
          {isPaid ? "Payment received." : "If you have paid, confirm it below to get your ticket."}
        </div>

        {completeState?.message && (
          <div className="rounded-[var(--radius)] border border-danger/30 bg-danger-soft px-3 py-2 font-mono text-[11px] text-danger">
            {completeState.message}
          </div>
        )}

        <form action={completeAction}>
          <input type="hidden" name="listingId" value={listingId} />
          <input type="hidden" name="paymentId" value={pendingPaymentId} />
          <button
            type="submit"
            disabled={completing}
            className="inline-flex h-10 w-full items-center justify-center rounded-[var(--radius)] bg-accent px-3 text-[12px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {completing ? "Completing transfer…" : isPaid ? "Complete ticket transfer" : "Confirm payment"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <form action={createAction} className="space-y-2">
      <input type="hidden" name="listingId" value={listingId} />
      {createState?.message && (
        <div className="rounded-[var(--radius)] border border-danger/30 bg-danger-soft px-3 py-2 font-mono text-[11px] text-danger">
          {createState.message}
        </div>
      )}
      <button
        type="submit"
        disabled={creating}
        className="inline-flex h-10 w-full items-center justify-center rounded-[var(--radius)] bg-accent px-3 text-[12px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {creating ? "Opening Paystack…" : pendingPaymentId ? "Try payment again" : "Pay with Paystack"}
      </button>
    </form>
  );
}
