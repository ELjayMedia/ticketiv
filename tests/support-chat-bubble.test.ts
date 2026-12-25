// @vitest-environment jsdom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const nav = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_CHATWOOT_BASE_URL = "https://chat.example.com"
  process.env.NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN = "abcdefghijklmnop"
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  return { pathname: "/", push: vi.fn() }
})
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useRouter: () => ({ push: nav.push }) }))

import { showsChatBubble } from "@/lib/support/chat-visibility"

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8")

describe("where the chat bubble shows", () => {
  it.each(["/", "/events/e1", "/tickets", "/tickets/t1", "/orders/o1/confirmation", "/help", "/support", "/refund-policy", "/resale"])(
    "shows on %s", (path) => expect(showsChatBubble(path)).toBe(true))
  it.each(["/events/e1/checkout", "/events/e1/seating", "/orders/o1/momo", "/orders/o1/refund", "/tickets/t1/transfer",
    "/tickets/t1/resale", "/resale/checkout/l1", "/checkout/waitlist/w1", "/tickets/print"])(
    "stays off %s", (path) => expect(showsChatBubble(path)).toBe(false))

  it("is only mounted in the buyer layouts", () => {
    expect(read("components/quiet/shell/consumer-frame.tsx")).toContain("<SupportChatBubble />")
    expect(read("app/(focused)/layout.tsx")).toContain("<SupportChatBubble />")
    for (const layout of ["app/layout.tsx", "app/(app)/layout.tsx", "app/(scanner)/layout.tsx", "app/(auth)/layout.tsx",
      "app/admin/layout.tsx", "app/orgs/[orgId]/layout.tsx", "components/quiet/shell/workspace-shell.tsx"]) {
      expect(read(layout)).not.toContain("SupportChat")
    }
  })
})

describe("chat bubble", () => {
  let host: HTMLDivElement
  let root: Root
  let Bubble: () => React.ReactNode
  const button = () => host.querySelector("button")
  const script = () => document.getElementById("ticketiv-chatwoot-sdk") as HTMLScriptElement | null
  const render = () => act(async () => root.render(createElement(Bubble)))
  const tap = () => act(async () => button()!.click())

  /** What Chatwoot's script does once downloaded. */
  function chatwootArrives() {
    window.chatwootSDK = {
      run: vi.fn(() => {
        window.$chatwoot = {
          isOpen: false,
          hasLoaded: true,
          setConversationCustomAttributes: vi.fn(),
          toggle: vi.fn((state) => {
            window.$chatwoot!.isOpen = state === "open"
            window.dispatchEvent(new Event(state === "open" ? "chatwoot:opened" : "chatwoot:closed"))
          }),
        }
        window.dispatchEvent(new Event("chatwoot:ready"))
      }),
    }
    script()!.dispatchEvent(new Event("load"))
  }

  beforeEach(async () => {
    vi.resetModules()
    Bubble = (await import("@/components/quiet/screens/support/support-chat-bubble")).SupportChatBubble
    nav.pathname = "/"
    nav.push.mockClear()
    host = document.body.appendChild(document.createElement("div"))
    root = createRoot(host)
  })
  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    document.body.innerHTML = ""
    document.cookie = "cw_conversation=; expires=Thu, 01 Jan 1970 00:00:00 GMT"
    delete window.$chatwoot
    delete window.chatwootSDK
  })

  it("downloads nothing until it is tapped, then opens and closes the chat", async () => {
    await render()
    expect(button()!.getAttribute("aria-label")).toBe("Chat with Ticketiv support")
    expect(script()).toBeNull()

    await tap()
    expect(script()!.src).toBe("https://chat.example.com/packs/js/sdk.js")
    await act(async () => chatwootArrives())
    expect(window.$chatwoot!.setConversationCustomAttributes).toHaveBeenCalledWith({ source: "ticketiv_chat_bubble" })
    expect(window.$chatwoot!.isOpen).toBe(true)
    expect(button()!.getAttribute("aria-label")).toBe("Close support chat")

    await tap()
    expect(window.$chatwoot!.isOpen).toBe(false)
  })

  it("goes to the support page when the chat cannot load, and can be tried again", async () => {
    await render()
    await tap()
    const first = script()
    await act(async () => { first!.dispatchEvent(new Event("error")) })
    expect(nav.push).toHaveBeenCalledWith("/support")
    await tap()
    expect(script()).not.toBe(first)
    await act(async () => chatwootArrives())
    expect(window.$chatwoot!.isOpen).toBe(true)
  })

  it("is hidden in checkout, but stays as the close button while the chat is open", async () => {
    nav.pathname = "/events/e1/checkout"
    await render()
    expect(button()).toBeNull()
    window.$chatwoot = { isOpen: true, hasLoaded: true, toggle: vi.fn() }
    await act(async () => { window.dispatchEvent(new Event("chatwoot:opened")) })
    expect(button()!.getAttribute("aria-label")).toBe("Close support chat")
  })

  it("loads quietly for someone who has chatted before", async () => {
    vi.useFakeTimers()
    document.cookie = "cw_conversation=abc"
    await render()
    expect(script()).toBeNull()
    await act(async () => { vi.advanceTimersByTime(3_000) })
    expect(script()).not.toBeNull()
  })

  it("closes the chat on leaving the buyer pages", async () => {
    vi.useFakeTimers()
    const toggle = vi.fn()
    window.$chatwoot = { isOpen: true, hasLoaded: true, toggle }
    await render()
    await act(async () => root.unmount())
    vi.runAllTimers()
    expect(toggle).toHaveBeenCalledWith("close")
    root = createRoot(host)
  })
})
