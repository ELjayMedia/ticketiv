"use client"

import { usePathname, useRouter } from "next/navigation"
import { useEffect, useState, useSyncExternalStore } from "react"

import { Icon } from "@/components/quiet/ui/icon"
import { cn } from "@/lib/cn"
import { closeSupportChat, hasChattedBefore, loadSupportChat, openSupportChat } from "@/lib/support/chat-client"
import { showsChatBubble } from "@/lib/support/chat-visibility"
import { supportChatConfig } from "@/lib/support/chatwoot-widget-core"

const config = supportChatConfig()

/** Bubbles on screen: moving between two buyer layouts swaps one for another and must not close the chat. */
let mounted = 0

function watchChat(onChange: () => void) {
  window.addEventListener("chatwoot:opened", onChange)
  window.addEventListener("chatwoot:closed", onChange)
  return () => {
    window.removeEventListener("chatwoot:opened", onChange)
    window.removeEventListener("chatwoot:closed", onChange)
  }
}

/**
 * Floating "chat with support" button for buyer pages. Chatwoot is only downloaded on the first tap, or in
 * the background for someone who has chatted before, so that they see a reply.
 */
export function SupportChatBubble() {
  const pathname = usePathname() ?? ""
  const router = useRouter()
  const open = useSyncExternalStore(watchChat, () => Boolean(window.$chatwoot?.isOpen), () => false)
  const [busy, setBusy] = useState(false)
  const visible = showsChatBubble(pathname)

  useEffect(() => {
    if (!config) return
    mounted += 1
    return () => {
      mounted -= 1
      // Leaving the buyer pages: without the bubble there is no close button on a computer.
      window.setTimeout(() => {
        if (mounted === 0) closeSupportChat()
      }, 0)
    }
  }, [])

  useEffect(() => {
    if (!config || !visible || !hasChattedBefore()) return
    const timer = window.setTimeout(() => void loadSupportChat(config).catch(() => {}), 3_000)
    return () => window.clearTimeout(timer)
  }, [visible])

  // Stay while the chat is open, even on a page that hides the bubble: it is also the close button.
  if (!config || (!visible && !open)) return null

  const onClick = async () => {
    if (open) {
      closeSupportChat()
      return
    }
    setBusy(true)
    try {
      await openSupportChat(config, "ticketiv_chat_bubble")
    } catch {
      router.push("/support") // it offers email when the chat is down
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-label={open ? "Close support chat" : "Chat with Ticketiv support"}
      aria-expanded={open}
      aria-busy={busy}
      className={cn(
        // On phones, sit above the tab bar and the event page's buy bar.
        "no-print fixed right-4 bottom-[calc(env(safe-area-inset-bottom)+6rem)] z-20 inline-flex h-14 w-14 items-center justify-center rounded-full bg-accent text-white shadow-lg hover:opacity-90",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent md:right-5 md:bottom-6",
      )}
    >
      <Icon name={busy ? "loader" : open ? "close" : "chat"} size={24} className={busy ? "animate-spin" : undefined} />
    </button>
  )
}
