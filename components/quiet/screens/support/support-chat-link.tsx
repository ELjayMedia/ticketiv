"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import type { MouseEvent, ReactNode } from "react"

import { openSupportChat } from "@/lib/support/chat-client"
import { supportChatConfig } from "@/lib/support/chatwoot-widget-core"

const config = supportChatConfig()

/**
 * Opens the chat over the current page, so a buyer keeps their checkout. It is still a normal link to
 * /support for a new tab, without JavaScript, or when the chat cannot load.
 */
export function SupportChatLink({ source, className, children }: { source: string; className?: string; children: ReactNode }) {
  const router = useRouter()

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!config || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    openSupportChat(config, source).catch(() => router.push("/support"))
  }

  return (
    <Link href="/support" className={className} onClick={onClick}>
      {children}
    </Link>
  )
}
