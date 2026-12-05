export const CASE_INBOX_FILTERS = ["open", "pending", "resolved"] as const
export type CaseInboxFilter = (typeof CASE_INBOX_FILTERS)[number]
export const CASE_CONVERSATION_ANCHOR = "case-conversation"
export const TICKET_RECOVERY_ANCHOR = "ticket-recovery"

export interface CaseRecoveryContext {
  caseId: number
  status: CaseInboxFilter
}

/** Only a conversation ID and an inbox filter can make up a return URL. */
export function readCaseRecoveryContext(caseId: unknown, status: unknown): CaseRecoveryContext | null {
  if (typeof caseId !== "string" || !/^[1-9]\d*$/.test(caseId)) return null
  const id = Number(caseId)
  if (!Number.isSafeInteger(id)) return null
  const filter = CASE_INBOX_FILTERS.find((value) => value === status)
  return filter ? { caseId: id, status: filter } : null
}

export function caseRecoveryHref(orderId: string, context: CaseRecoveryContext): string {
  const query = new URLSearchParams({ caseId: String(context.caseId), caseStatus: context.status })
  return `/super-admin/order/${encodeURIComponent(orderId)}?${query}#${TICKET_RECOVERY_ANCHOR}`
}

export function caseReturnHref({ caseId, status }: CaseRecoveryContext): string {
  const query = new URLSearchParams({ status, c: String(caseId) })
  return `/super-admin/cases?${query}#${CASE_CONVERSATION_ANCHOR}`
}
