import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { chatwootSdkUrl, chatwootWidgetConfig } from "@/lib/support/chatwoot-widget-core"

describe("Chatwoot support widget", () => {
  it("accepts a secure website inbox configuration", () => {
    const config = chatwootWidgetConfig("https://chat.example.com/app/", "abcdefghijklmnop")
    expect(config).toEqual({ baseUrl: "https://chat.example.com", websiteToken: "abcdefghijklmnop" })
    expect(chatwootSdkUrl(config!)).toBe("https://chat.example.com/packs/js/sdk.js")
  })

  it("rejects missing, malformed, and insecure settings", () => {
    expect(chatwootWidgetConfig(undefined, undefined)).toBeNull()
    expect(chatwootWidgetConfig("http://chat.example.com", "abcdefghijklmnop")).toBeNull()
    expect(chatwootWidgetConfig("https://chat.example.com", "short")).toBeNull()
  })

  it("keeps agent credentials out of the public support surface", () => {
    const page = readFileSync(resolve(process.cwd(), "app/(consumer)/support/page.tsx"), "utf8")
    const widget = readFileSync(resolve(process.cwd(), "components/quiet/screens/support/support-chat.tsx"), "utf8")
    expect(page).toContain("NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN")
    // The loader is shared by the support page, the chat bubble and the checkout links.
    const client = readFileSync(resolve(process.cwd(), "lib/support/chat-client.ts"), "utf8")
    const bubble = readFileSync(resolve(process.cwd(), "components/quiet/screens/support/support-chat-bubble.tsx"), "utf8")
    expect(page + widget + client + bubble).not.toContain("CHATWOOT_API_TOKEN")
    expect(widget).toContain("openSupportChat(config")
    expect(client).toContain("hideMessageBubble: true")
    expect(client).toContain('window.$chatwoot?.toggle("open")')
  })

  it("allows only the required Chatwoot origins in the report-only CSP", () => {
    const nextConfig = readFileSync(resolve(process.cwd(), "next.config.mjs"), "utf8")
    expect(nextConfig).toContain(
      "script-src 'self' 'unsafe-inline' https://*.posthog.com https://chat.eljaymedia.com;",
    )
    expect(nextConfig).not.toContain("vercel-insights.com")
    expect(nextConfig).toContain("https://chat.eljaymedia.com wss://chat.eljaymedia.com;")
    expect(nextConfig).toContain("frame-src 'self' https://www.google.com https://chat.eljaymedia.com;")
  })
})
