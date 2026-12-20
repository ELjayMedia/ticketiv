"use client"

import { useState, useTransition } from "react"

import { Button } from "@/components/quiet/ui/button"
import { Icon } from "@/components/quiet/ui/icon"

import { stopMessagesAction } from "./actions"

export function StopMessagesButton({ token }: { token: string }) {
  const [pending, startTransition] = useTransition()
  const [state, setState] = useState<"idle" | "done" | "error">("idle")

  if (state === "done") {
    return (
      <p role="status" className="flex items-center gap-2 text-[14px] font-semibold text-success">
        <Icon name="checkCircle" size={16} />
        Done. We won&rsquo;t send these messages again.
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="primary"
        size="md"
        disabled={pending}
        className="self-start"
        onClick={() => startTransition(async () => setState((await stopMessagesAction(token)).ok ? "done" : "error"))}
      >
        {pending ? "Saving…" : "Stop these messages"}
      </Button>
      {state === "error" && <p role="alert" className="text-[13px] text-danger">That didn&rsquo;t work. Try again in a moment.</p>}
    </div>
  )
}
