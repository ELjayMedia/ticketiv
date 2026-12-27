/**
 * Whether Ticketiv offers ticket resale at all (product decision, not a flag).
 *
 * Lethu decided on 27 Dec 2026 that Ticketiv has no resale feature for now.
 * While this is false:
 *   - no resale entry point is shown to fans (account menu, profile, My
 *     tickets, ticket view, sold-out notice), and help, terms and refund
 *     copy don't describe resale as something Ticketiv offers;
 *   - every resale page, server action and route stays unreachable, even if
 *     the `resale_enabled` platform flag is switched on in the command centre
 *     (isFeatureEnabled returns false for it).
 *
 * The resale code, tables and database functions are kept. To bring resale
 * back, set this to true; `resale_enabled` (and its exclusions) then decides
 * where it is on, as before.
 *
 * Plain module with no server-only import, so client components can read it.
 */
export const RESALE_OFFERED = false as boolean
