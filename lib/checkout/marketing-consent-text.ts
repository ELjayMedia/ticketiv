/**
 * The exact words next to the unticked checkout box. Stored with each consent
 * so we can show what someone agreed to. Bump the version prefix whenever the
 * wording changes. Pure: imported by the checkout screens for the label.
 */
export const MARKETING_CONSENT_TEXT =
  "v1: Send me news about upcoming events and offers from Ticketiv by email, SMS or WhatsApp. I can stop at any time."

/** The label shown to the buyer (the stored text without its version). */
export const MARKETING_CONSENT_LABEL = MARKETING_CONSENT_TEXT.replace(/^v\d+: /, "")
