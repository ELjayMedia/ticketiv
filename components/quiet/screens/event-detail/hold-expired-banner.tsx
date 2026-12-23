"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

// Shown when checkout sends the buyer back with ?hold_expired=1. It reads the
// query string in the browser so the event page itself can stay cached
// (TICK-536: fast event page on weak data).
export function HoldExpiredBanner() {
  const searchParams = useSearchParams();
  const [dismissed, setDismissed] = React.useState(false);
  if (dismissed || searchParams.get("hold_expired") !== "1") return null;
  return (
    <div
      role="alert"
      className="bg-danger/10 border-b border-danger/20 px-5 py-2.5 text-[13px] text-danger flex items-center justify-between"
    >
      <span>Your reservation expired — select tickets again to continue.</span>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed(true)}
        className="ml-4 shrink-0 hover:opacity-70"
      >
        ✕
      </button>
    </div>
  );
}
