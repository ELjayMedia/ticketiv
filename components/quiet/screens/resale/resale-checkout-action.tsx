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
  paymentStatus?: {
    status: string;
    provider: string;
    amountCents: number;
    currency: string;
    isSucceeded: boolean;
  } | null;
}

function statusLabel(status: string | null | undefined): string {
  return (status || "pending").replaceAll("_", " ");
}

export function ResaleCheckoutAction({
  listingId,
  pendingOrderId,
  pendingPaymentId,
  paymentStatus,
}: ResaleCheckoutActionProps) {
  const [createState, createAction, creating] = useActionState(createResaleCheckout, null);
  const [completeState, completeAction, completing] = useActionState(completeResaleCheckout, null);

  if (pendingOrderId && pendingPaymentId) {
    const canComplete = paymentStatus?.isSucceeded === true;

    return (
      <div className="space-y-2">
        <div className="rounded-[var(--radius)] border border-accent bg-accent-soft px-3 py-2 font-mono text-[11px] leading-relaxed text-accent">
          Pending resale checkout created. Provider: {paymentStatus?.provider ?? "pending"} · Status: {statusLabel(paymentStatus?.status)}
        </div>

        {completeState?.message && (
          <div className="rounded-[var(--radius)] border border-danger/30 bg-danger-soft px-3 py-2 font-mono text-[11px] text-danger">
            {completeState.message}
          </div>
        )}

        {canComplete ? (
          <form action={completeAction}>
            <input type="hidden" name="listingId" value={listingId} />
            <input type="hidden" name="paymentId" value={pendingPaymentId} />
            <button
              type="submit"
              disabled={completing}
              className="inline-flex h-10 w-full items-center justify-center rounded-[var(--radius)] bg-accent px-3 text-[12px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {completing ? "Completing transfer…" : "Complete ticket transfer"}
            </button>
          </form>
        ) : (
          // TICK-465: the buyer may be back from Paystack before its webhook
          // lands. Checking runs the same server-side Paystack verification as
          // completion, so nothing is completed unless Paystack confirms it.
          <form action={completeAction}>
            <input type="hidden" name="listingId" value={listingId} />
            <input type="hidden" name="paymentId" value={pendingPaymentId} />
            <button
              type="submit"
              disabled={completing}
              className="inline-flex h-10 w-full items-center justify-center rounded-[var(--radius)] bg-surface-2 px-3 text-[12px] font-semibold text-ink-2 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {completing ? "Checking payment…" : "I've paid, check my payment"}
            </button>
          </form>
        )}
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
        {creating ? "Opening Paystack…" : "Pay with card"}
      </button>
    </form>
  );
}
