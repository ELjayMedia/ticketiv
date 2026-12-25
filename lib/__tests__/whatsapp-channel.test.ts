import { afterEach, describe, expect, it, vi } from "vitest"

import { WHATSAPP_SENDERS } from "@/lib/notifications/channels/whatsapp"

vi.mock("@/lib/integrations/runtime", () => ({
  resolveChannel: vi.fn(),
  hasRequiredSettings: vi.fn(),
}))

const ticketUrl = "https://uat.example.test/t/demo_token?source=whatsapp&order=demo"
const body = `Your ticket is ready!\r\n\r\nMavuso Derby Day\t•      1 ticket\n\nOpen your ticket:\n${ticketUrl}`
const send = WHATSAPP_SENDERS.meta_cloud!

function mockFetch() {
  const request = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({ messages: [{ id: "wamid.test" }] }),
  )
  vi.stubGlobal("fetch", request)
  return request
}

afterEach(() => vi.unstubAllGlobals())

describe("Meta WhatsApp payload", () => {
  it("keeps the secure link intact and sends a single-line body parameter in template mode", async () => {
    const request = mockFetch()
    const result = await send({ to: "+268 7600 0000", body }, "test-token", {
      WHATSAPP_PHONE_NUMBER_ID: "test-id",
      WHATSAPP_TEMPLATE: "ticket_delivery",
    })

    expect(result).toEqual({ status: "sent", ref: "wamid.test", provider: "meta_cloud" })
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      messaging_product: "whatsapp",
      to: "26876000000",
      type: "template",
      template: {
        name: "ticket_delivery",
        language: { code: "en" },
        components: [{
          type: "body",
          parameters: [{
            type: "text",
            text: `Your ticket is ready! Mavuso Derby Day • 1 ticket Open your ticket: ${ticketUrl}`,
          }],
        }],
      },
    })
  })

  it("preserves the exact layout and preview request for in-session text sends", async () => {
    const request = mockFetch()
    await send({ to: "+268 7600 0000", body }, "test-token", {
      WHATSAPP_PHONE_NUMBER_ID: "test-id",
    })

    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      messaging_product: "whatsapp",
      to: "26876000000",
      type: "text",
      text: { preview_url: true, body },
    })
  })

  it("sends the ticket card as the template image header only when the template declares one", async () => {
    const image = "https://uat.example.test/api/orders/preview/demo_token"
    const request = mockFetch()
    await send({ to: "+268 7600 0000", body, headerImageUrl: image }, "test-token", {
      WHATSAPP_PHONE_NUMBER_ID: "test-id",
      WHATSAPP_TEMPLATE: "ticket_delivery",
      WHATSAPP_TEMPLATE_HEADER: "image",
    })
    await send({ to: "+268 7600 0000", body, headerImageUrl: image }, "test-token", {
      WHATSAPP_PHONE_NUMBER_ID: "test-id",
      WHATSAPP_TEMPLATE: "ticket_delivery",
    })

    const withHeader = JSON.parse(String(request.mock.calls[0][1]?.body))
    const withoutHeader = JSON.parse(String(request.mock.calls[1][1]?.body))
    expect(withHeader.template.components[0]).toEqual({
      type: "header",
      parameters: [{ type: "image", image: { link: image } }],
    })
    expect(withHeader.template.components[1].type).toBe("body")
    expect(withoutHeader.template.components).toHaveLength(1)
    expect(withoutHeader.template.components[0].type).toBe("body")
  })
})
