import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  sendWhatsApp: vi.fn(),
  sendSms: vi.fn(),
  sendEmail: vi.fn(),
  sentKeys: new Set<string>(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@/lib/notifications/channels/whatsapp", () => ({
  sendWhatsApp: mocks.sendWhatsApp,
  isWhatsAppConfigured: vi.fn().mockResolvedValue(true),
}))
vi.mock("@/lib/notifications/channels/sms", () => ({
  sendSms: mocks.sendSms,
  isSmsConfigured: vi.fn().mockResolvedValue(true),
}))
vi.mock("@/lib/notifications/channels/email", () => ({ sendEmail: mocks.sendEmail }))
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      let key = ""
      const query = {
        select: () => query,
        eq: (column: string, value: string) => {
          if (column === "dedupe_key") key = value
          return query
        },
        limit: () => query,
        maybeSingle: async () => ({ data: mocks.sentKeys.has(key) ? { id: "n1" } : null }),
        insert: async () => ({ error: null }),
      }
      return query
    },
  }),
}))

import { sendTransactionalNotification } from "@/lib/notifications/transactional"

const input = {
  userId: "u1",
  orderId: "o1",
  eventId: "e1",
  template: "ticket_issued" as const,
  payload: {
    eventName: "Sundown Sessions",
    eventDate: "14 Mar 2027, 18:00",
    ticketType: "General",
    ticketCount: 1,
    totalLabel: "SZL 450.00",
    ticketUrl: "https://ticketiv.app/o/x.y",
    receiptUrl: "https://ticketiv.app/orders/o1/confirmation",
  },
  recipient: { email: "buyer@example.test", phone: "+26876000000", emailOptIn: true },
}

describe("ticket delivery to a phone", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.sentKeys.clear()
    mocks.sendEmail.mockResolvedValue({ status: "sent", ref: "e", provider: "resend" })
    mocks.sendSms.mockResolvedValue({ status: "sent", ref: "s", provider: "twilio" })
  })

  it("skips SMS when WhatsApp delivered, so the buyer gets one phone message", async () => {
    mocks.sendWhatsApp.mockResolvedValue({ status: "sent", ref: "w", provider: "meta_cloud" })
    const outcomes = await sendTransactionalNotification(input)
    expect(mocks.sendSms).not.toHaveBeenCalled()
    expect(outcomes).toEqual([
      { channel: "whatsapp", status: "sent" },
      { channel: "sms", status: "skipped" },
      { channel: "email", status: "sent" },
    ])
  })

  it("falls back to SMS when WhatsApp fails", async () => {
    mocks.sendWhatsApp.mockResolvedValue({ status: "failed", error: "131026", provider: "meta_cloud" })
    await sendTransactionalNotification(input)
    expect(mocks.sendSms).toHaveBeenCalledTimes(1)
  })

  it("does not send SMS on a retry after an earlier WhatsApp delivery", async () => {
    mocks.sentKeys.add("ticket_issued:o1:whatsapp")
    await sendTransactionalNotification(input)
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled()
    expect(mocks.sendSms).not.toHaveBeenCalled()
  })

  it("passes the ticket card through as the WhatsApp header image", async () => {
    mocks.sendWhatsApp.mockResolvedValue({ status: "sent", ref: "w", provider: "meta_cloud" })
    await sendTransactionalNotification({
      ...input,
      payload: { ...input.payload, previewImageUrl: "https://ticketiv.app/api/orders/preview/x.y" },
    })
    expect(mocks.sendWhatsApp.mock.calls[0][0].headerImageUrl).toBe("https://ticketiv.app/api/orders/preview/x.y")
  })
})
