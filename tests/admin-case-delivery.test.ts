import { describe, expect, it } from "vitest"

import { CASE_DELIVERY_LABEL, summarizeCaseDelivery } from "@/lib/super-admin/case-delivery"

describe("support case delivery evidence", () => {
  it("distinguishes a failed history read from an empty history", () => {
    expect(summarizeCaseDelivery(null)).toBe("unavailable")
    expect(summarizeCaseDelivery([])).toBe("unrecorded")
  })

  it("does not mistake an in-app, push, or unknown-channel alert for an outbound ticket send", () => {
    expect(summarizeCaseDelivery([
      { channel: "in_app", status: "sent" },
      { channel: "push", status: "sent" },
      { channel: null, status: "sent" },
    ])).toBe("unrecorded")
  })

  it("reports pending, failed, and sent evidence without claiming receipt", () => {
    expect(summarizeCaseDelivery([{ channel: "email", status: "queued" }])).toBe("queued")
    expect(summarizeCaseDelivery([{ channel: "whatsapp", status: "failed" }])).toBe("failed")
    expect(summarizeCaseDelivery([{ channel: "sms", status: "delivered" }])).toBe("sent")
    expect(CASE_DELIVERY_LABEL.sent).toBe("Send recorded")
  })

  it("does not hide a recorded failure behind a successful send", () => {
    expect(summarizeCaseDelivery([
      { channel: "email", status: "sent" },
      { channel: "whatsapp", status: "failed" },
    ])).toBe("mixed")
  })
})
