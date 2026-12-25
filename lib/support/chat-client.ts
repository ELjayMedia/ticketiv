import { chatwootSdkUrl, type ChatwootWidgetConfig } from "@/lib/support/chatwoot-widget-core"

declare global {
  interface Window {
    chatwootSDK?: {
      run: (options: { websiteToken: string; baseUrl: string }) => void
    }
    chatwootSettings?: Record<string, unknown>
    $chatwoot?: {
      isOpen?: boolean
      hasLoaded?: boolean
      toggle: (state?: "open" | "close") => void
      setConversationCustomAttributes?: (attributes: Record<string, string>) => void
    }
  }
}

const SCRIPT_ID = "ticketiv-chatwoot-sdk"
const LOAD_TIMEOUT_MS = 15_000

let loading: Promise<void> | null = null

/** Load Chatwoot once per page visit. A failed load can be tried again. */
export function loadSupportChat(config: ChatwootWidgetConfig): Promise<void> {
  if (window.$chatwoot?.hasLoaded) return Promise.resolve()
  if (loading) return loading

  loading = new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      window.clearTimeout(timer)
      window.removeEventListener("chatwoot:ready", onReady)
      if (error) {
        loading = null
        reject(error)
      } else resolve()
    }
    const onReady = () => finish()
    const timer = window.setTimeout(() => finish(new Error("Support chat took too long to load")), LOAD_TIMEOUT_MS)
    window.addEventListener("chatwoot:ready", onReady)

    window.chatwootSettings = {
      // Ticketiv draws its own bubble (support-chat-bubble.tsx), clear of the tab bar and buy buttons.
      hideMessageBubble: true,
      position: "right",
      locale: "en",
      useBrowserLanguage: false,
      darkMode: "auto",
      enableFileUpload: true,
      enableEmojiPicker: true,
      enableEndConversation: true,
    }

    // The script is there but the chat window never answered: keep waiting for "ready" on this attempt.
    if (window.$chatwoot) return
    if (window.chatwootSDK) {
      window.chatwootSDK.run(config)
      return
    }

    document.getElementById(SCRIPT_ID)?.remove()
    const script = document.createElement("script")
    script.id = SCRIPT_ID
    script.src = chatwootSdkUrl(config)
    script.async = true
    script.addEventListener("load", () => window.chatwootSDK?.run(config), { once: true })
    script.addEventListener("error", () => finish(new Error("Support chat could not be loaded")), { once: true })
    document.body.appendChild(script)
  })
  return loading
}

/** Load the chat if needed and open it. `source` tells support agents which page it came from. */
export async function openSupportChat(config: ChatwootWidgetConfig, source: string): Promise<void> {
  await loadSupportChat(config)
  window.$chatwoot?.setConversationCustomAttributes?.({ source })
  window.$chatwoot?.toggle("open")
}

export function closeSupportChat(): void {
  if (window.$chatwoot?.isOpen) window.$chatwoot.toggle("close")
}

/** Chatwoot sets this cookie on our domain once someone has opened the chat. */
export function hasChattedBefore(): boolean {
  return /(?:^|;\s*)cw_conversation=/.test(document.cookie)
}
