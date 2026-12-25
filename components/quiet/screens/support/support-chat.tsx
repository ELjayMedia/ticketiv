"use client"

import { useEffect, useState } from "react"

import { Button } from "@/components/quiet/ui/button"
import { Icon } from "@/components/quiet/ui/icon"
import { loadSupportChat, openSupportChat } from "@/lib/support/chat-client"
import type { ChatwootWidgetConfig } from "@/lib/support/chatwoot-widget-core"

export function SupportChat({ config }: { config: ChatwootWidgetConfig | null }) {
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!config) return
    let active = true
    loadSupportChat(config).then(
      () => active && setReady(true),
      () => active && setFailed(true),
    )
    return () => {
      active = false
    }
  }, [config])

  const openChat = () => {
    if (config) openSupportChat(config, "ticketiv_support_page").catch(() => setFailed(true))
  }

  if (!config || failed) {
    return (
      <div className="rounded-md bg-warning-soft px-3 py-2 text-[13px] text-ink-2" role="status">
        Live chat is temporarily unavailable. Email support instead and we will route the request to the same team.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
          <Icon name="bell" size={18} />
        </span>
        <div>
          <h2 className="text-[15px] font-semibold text-ink">Chat with Ticketiv support</h2>
          <p className="mt-0.5 text-[13px] leading-relaxed text-ink-2">
            Your message opens a case in Chatwoot for the Ticketiv super-admin support team.
          </p>
        </div>
      </div>
      <Button type="button" variant="accent" size="md" onClick={openChat}>
        {ready ? "Start support chat" : "Open support chat"}
        <Icon name="arrowR" size={14} />
      </Button>
    </div>
  )
}
