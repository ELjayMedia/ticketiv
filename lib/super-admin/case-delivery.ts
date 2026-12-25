export type CaseDeliveryEvidence = "unavailable" | "unrecorded" | "queued" | "sent" | "failed" | "mixed"

export const CASE_DELIVERY_LABEL: Record<CaseDeliveryEvidence, string> = {
  unavailable: "Send history unavailable",
  unrecorded: "No send recorded",
  queued: "Send pending",
  sent: "Send recorded",
  failed: "Send failure recorded",
  mixed: "Both sends and failures recorded",
}

/** Summarize recorded outbound attempts, not whether a customer received a ticket. */
export function summarizeCaseDelivery(
  rows: ReadonlyArray<{ channel: string | null; status: string | null }> | null,
): CaseDeliveryEvidence {
  if (!rows) return "unavailable"
  const outbound = rows.filter(({ channel }) => channel === "email" || channel === "sms" || channel === "whatsapp")
  const sent = outbound.some(({ status }) => status === "sent" || status === "delivered")
  const failed = outbound.some(({ status }) => status === "failed")
  if (sent && failed) return "mixed"
  if (sent) return "sent"
  if (failed) return "failed"
  if (outbound.some(({ status }) => status === "pending" || status === "queued" || status === "processing")) return "queued"
  return "unrecorded"
}
