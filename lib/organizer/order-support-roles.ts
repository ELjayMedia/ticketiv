/**
 * TICK-577: who may work an event's order page, in one place for the page and
 * the refund actions it calls, so the page never turns away someone the
 * actions allow (or the other way round).
 *
 *   support  — open an order, refund a ticket, approve a requested refund:
 *              owners, admins and the finance role
 *   manual   — mark a manual refund as paid out: owners, admins and finance
 *   revoke   — void a ticket without a refund: event management only, as the
 *              database allows (order_items updates need app.is_org_manager)
 */

export const ORDER_SUPPORT_ROLES: ReadonlySet<string> = new Set([
  "admin",
  "organizer",
  "organizer_owner",
  "organizer_admin",
  "finance",
  "finance_manager",
])

export const MANUAL_REFUND_COMPLETION_ROLES: ReadonlySet<string> = new Set([
  "admin",
  "organizer_owner",
  "organizer_admin",
  "finance",
  "finance_manager",
])

export const TICKET_REVOKE_ROLES: ReadonlySet<string> = new Set([
  "admin",
  "organizer",
  "organizer_owner",
  "organizer_admin",
])

export function canSupportOrders(role: string | null | undefined): boolean {
  return ORDER_SUPPORT_ROLES.has(String(role ?? ""))
}
