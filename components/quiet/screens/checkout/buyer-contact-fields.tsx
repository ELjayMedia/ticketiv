"use client";

import * as React from "react";

import { FormField } from "@/components/quiet/ui/form";
import { isValidBuyerEmail, normalizeBuyerPhone } from "@/lib/checkout/contact";

/* ──────────────────────────────────────────────────────────────
 * "Send tickets to": email, cellphone or both.
 *
 * Shared by mobile and desktop checkout. With phone delivery
 * (WhatsApp / SMS) configured, either field is enough; without it
 * only the email is asked for. Card payments still need an email,
 * because Paystack won't start a payment without one.
 *
 * Field errors only show once a field has been left, so a buyer
 * isn't told off mid-typing; the pay button names the blocker.
 * ────────────────────────────────────────────────────────────── */

export function BuyerContactFields({
  email,
  phone,
  onEmailChange,
  onPhoneChange,
  phoneDelivery,
  emailRequired,
  disabled,
  autoFocus,
}: {
  email: string;
  phone: string;
  onEmailChange: (value: string) => void;
  onPhoneChange: (value: string) => void;
  phoneDelivery: boolean;
  emailRequired: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const [touched, setTouched] = React.useState({ email: false, phone: false });

  const emailError =
    touched.email && email.trim() && !isValidBuyerEmail(email)
      ? "Check your email address."
      : touched.email && emailRequired && !email.trim()
        ? "Card payments need an email for the receipt."
        : undefined;
  const phoneError =
    touched.phone && phone.trim() && !normalizeBuyerPhone(phone)
      ? "Use 8 digits for an Eswatini number, or + and the country code."
      : undefined;

  if (!phoneDelivery) {
    return (
      <div className="flex flex-col gap-2">
        <span className="text-label">Send tickets to</span>
        <FormField
          id="buyer-email"
          label="Email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => onEmailChange(e.target.value)}
          onBlur={() => setTouched((t) => ({ ...t, email: true }))}
          error={emailError}
          disabled={disabled}
          autoFocus={autoFocus}
        />
      </div>
    );
  }

  return (
    <fieldset className="flex flex-col gap-3" disabled={disabled}>
      <legend className="text-label mb-1">Send tickets to</legend>
      <p className="-mt-1 text-[13px] text-ink-3">
        {emailRequired
          ? "Card payments need an email. Add your cellphone too to get the tickets on WhatsApp or SMS."
          : "Your email, your cellphone, or both. Tickets to a cellphone arrive on WhatsApp or by SMS."}
      </p>
      <FormField
        id="buyer-phone"
        label="Cellphone"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="7612 3456"
        value={phone}
        onChange={(e) => onPhoneChange(e.target.value)}
        onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
        error={phoneError}
        hint={phoneError ? undefined : "Eswatini numbers need no country code."}
        autoFocus={autoFocus}
      />
      <FormField
        id="buyer-email"
        label={emailRequired ? "Email" : "Email (optional with a cellphone)"}
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="you@example.com"
        value={email}
        onChange={(e) => onEmailChange(e.target.value)}
        onBlur={() => setTouched((t) => ({ ...t, email: true }))}
        error={emailError}
      />
    </fieldset>
  );
}
