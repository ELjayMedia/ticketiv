"use client"

import { MARKETING_CONSENT_LABEL } from "@/lib/checkout/marketing-consent-text"

/**
 * The optional, unticked "send me news" box. Not needed to buy; ticking it
 * records consent (with this exact wording) against the order's contacts.
 */
export function MarketingOptIn({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-5 text-ink-2">
      <input
        type="checkbox"
        name="marketingOptIn"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
      />
      <span>{MARKETING_CONSENT_LABEL}</span>
    </label>
  )
}
