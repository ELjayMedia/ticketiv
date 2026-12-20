"use client"

import { useActionState, useState } from "react"

import { Button } from "@/components/quiet/ui/button"
import { cn } from "@/lib/cn"
import { IDLE_RESULT, type ConsoleActionResult } from "@/lib/super-admin/console"

type ServerAction = (prev: ConsoleActionResult, formData: FormData) => Promise<ConsoleActionResult>

/** Approve / reject an account merge, or retry finishing an approved one. */
export function AccountMergeReviewForm({
  action,
  requestId,
  mode,
}: {
  action: ServerAction
  requestId: string
  mode: "decide" | "finish"
}) {
  const [note, setNote] = useState("")
  const [checked, setChecked] = useState(false)
  const [state, formAction, pending] = useActionState(action, IDLE_RESULT)
  const noteOk = note.trim().length >= 5

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="requestId" value={requestId} />
      {mode === "decide" ? (
        <>
          <label className="flex flex-col gap-1">
            <span className="text-[13px] font-semibold text-ink">Note</span>
            <textarea
              name="note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="What you checked. The person sees this if you reject. Required to reject."
              className="rounded-[var(--radius)] border border-line-2 bg-surface px-3 py-2 text-[14px] outline-none focus:border-accent focus:ring-[3px] focus:ring-accent-soft"
            />
          </label>
          <label className="flex items-start gap-2 text-[13px] text-ink-2">
            <input type="checkbox" className="mt-0.5" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            <span>The selfie matches the ID, and the name on the ID matches both accounts (or neither has a name). Merging can&apos;t be undone.</span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="intent" value="approve" variant="accent" size="sm" disabled={pending || !checked}>
              {pending ? "Working…" : "Approve and merge"}
            </Button>
            <Button type="submit" name="intent" value="reject" variant="outline" size="sm" disabled={pending || !noteOk}>
              Reject
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-[13px] text-ink-2">
            Approved and the data has moved, but the last step (closing the old account and moving its sign-in) didn&apos;t finish.
          </p>
          <div>
            <Button type="submit" name="intent" value="finish" variant="accent" size="sm" disabled={pending}>
              {pending ? "Finishing…" : "Finish merge"}
            </Button>
          </div>
        </div>
      )}
      {state.status !== "idle" ? (
        <p
          role={state.status === "error" ? "alert" : "status"}
          className={cn("rounded-md px-3 py-2 text-[13px]", state.status === "done" ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}
        >
          {state.message}
        </p>
      ) : null}
    </form>
  )
}
