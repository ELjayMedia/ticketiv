"use client"

import { useActionState, useEffect, useRef } from "react"

import type { ArtistActionResult } from "@/app/manage/artists/[artistId]/actions"
import { Button } from "@/components/quiet/ui/button"
import { FormField } from "@/components/quiet/ui/form"
import { EXTERNAL_DATE_TIME_ZONES } from "@/lib/artists/external-dates"
import { cn } from "@/lib/cn"

type Action = (prev: ArtistActionResult | null, formData: FormData) => Promise<ArtistActionResult>

const selectClass =
  "h-[42px] rounded-md border border-line-2 bg-surface px-3 text-[14px] outline-none focus:border-accent focus:ring-[3px] focus:ring-accent-soft"

function Result({ state }: { state: ArtistActionResult | null }) {
  if (!state) return null
  return (
    <p role={state.ok ? "status" : "alert"} className={cn("rounded-md px-3 py-2 text-[13px]", state.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}>
      {state.message}
    </p>
  )
}

/** TICK-563: add a tour date sold on another site. */
export function ExternalTourDateForm({ artistId, action }: { artistId: string; action: Action }) {
  const [state, formAction, pending] = useActionState(action, null)
  const formRef = useRef<HTMLFormElement>(null)
  // Clear the fields after a date is added, so the next one starts empty.
  useEffect(() => {
    if (state?.ok) formRef.current?.reset()
  }, [state])
  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="artistId" value={artistId} />
      <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">
        <FormField label="Date" name="date" type="date" required />
        <FormField label="Start time" name="time" type="time" required defaultValue="19:00" />
        <FormField label="Venue" name="venueName" required maxLength={120} placeholder="e.g. Joburg Theatre" />
        <FormField label="City" name="city" required maxLength={80} placeholder="e.g. Johannesburg" />
        <label className="flex flex-col gap-1">
          <span className="text-label">Country (sets the local time)</span>
          <select name="tz" defaultValue="Africa/Mbabane" className={selectClass}>
            {EXTERNAL_DATE_TIME_ZONES.map(([zone, country]) => (
              <option key={zone} value={zone}>
                {country}
              </option>
            ))}
          </select>
        </label>
        <FormField label="Show name (optional)" name="title" maxLength={120} placeholder="e.g. Gospel Night Live" />
        <div className="sm:col-span-2">
          <FormField
            label="Ticket link"
            name="ticketUrl"
            type="url"
            required
            maxLength={500}
            placeholder="https://"
            hint="Where fans buy tickets, for example a Quicket or Webtickets page. It must start with https://. Ticketiv doesn't sell these tickets."
          />
        </div>
      </fieldset>
      <div>
        <Button type="submit" variant="accent" disabled={pending}>
          {pending ? "Adding…" : "Add tour date"}
        </Button>
      </div>
      <Result state={state} />
    </form>
  )
}

export function RemoveExternalTourDateButton({ artistId, id, action }: { artistId: string; id: string; action: Action }) {
  const [state, formAction, pending] = useActionState(action, null)
  return (
    <form action={formAction} className="flex flex-col items-end gap-1">
      <input type="hidden" name="artistId" value={artistId} />
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending}>
        {pending ? "…" : "Remove"}
      </Button>
      {state && !state.ok ? <span role="alert" className="text-[12px] text-danger">{state.message}</span> : null}
    </form>
  )
}
