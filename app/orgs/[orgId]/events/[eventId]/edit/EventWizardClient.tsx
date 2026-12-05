"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"

import { DuplicateEventNotice } from "@/components/event-wizard/DuplicateEventNotice"
import { EventReadinessPanel } from "@/components/event-wizard/EventReadinessPanel"
import { BasicsStep } from "@/components/event-wizard/steps/BasicsStep"
import { LineupStep } from "@/components/event-wizard/steps/LineupStep"
import { PoliciesStep } from "@/components/event-wizard/steps/PoliciesStep"
import { PublishStep } from "@/components/event-wizard/steps/PublishStep"
import { ScheduleStep } from "@/components/event-wizard/steps/ScheduleStep"
import { SponsorsStep } from "@/components/event-wizard/steps/SponsorsStep"
import { TicketsStep } from "@/components/event-wizard/steps/TicketsStep"
import { VenueStep } from "@/components/event-wizard/steps/VenueStep"
import { Card, CardBody } from "@/components/quiet/ui/card"
import { Chip } from "@/components/quiet/ui/chip"
import { Icon } from "@/components/quiet/ui/icon"
import { useEventRealtime } from "@/hooks/use-event-realtime"
import styles from "./EventWizardClient.module.css"
import { EVENT_SETUP_STAGES, EVENT_SETUP_STEPS, getEventSetupStep, type EventSetupStep } from "./event-setup-steps"

// TICK-48 / TICK-361 — Event editor shell (Quiet UI)

type EditableEvent = {
  id: string
  org_id: string
  title: string | null
  status: string | null
  [key: string]: unknown
}

type EventChangePayload = {
  eventType?: string
  new?: Partial<EditableEvent>
}

export default function EventWizardClient({ orgId, eventId }: { orgId: string; eventId: string }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const current = getEventSetupStep(searchParams?.get("step"))
  const { key: step, stage } = current
  const stageIndex = EVENT_SETUP_STAGES.findIndex((item) => item.key === stage)
  const relatedSteps = EVENT_SETUP_STEPS.filter((item) => item.stage === stage)

  const [event, setEvent] = useState<EditableEvent | null>(null)
  const [loading, setLoading] = useState(true)
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle")
  const [readinessRefreshKey, setReadinessRefreshKey] = useState(0)
  const saveStateTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const readinessTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        const response = await fetch(`/api/events/${eventId}`, { cache: "no-store" })
        const payload = (await response.json().catch(() => ({}))) as { event?: EditableEvent }
        if (cancelled) return

        if (!response.ok || !payload.event || payload.event.org_id !== orgId) setEvent(null)
        else setEvent(payload.event)
      } catch {
        if (!cancelled) setEvent(null)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [orgId, eventId])

  useEffect(() => {
    return () => {
      if (saveStateTimer.current) clearTimeout(saveStateTimer.current)
      if (readinessTimer.current) clearTimeout(readinessTimer.current)
    }
  }, [])

  const onRealtimeChange = useCallback((payload: EventChangePayload) => {
    if (payload?.eventType === "UPDATE" || payload?.eventType === "INSERT") {
      setEvent((previous) => (previous ? { ...previous, ...(payload.new ?? {}) } : previous))
      setSaveState("saved")
      setReadinessRefreshKey((previous) => previous + 1)
      if (saveStateTimer.current) clearTimeout(saveStateTimer.current)
      saveStateTimer.current = setTimeout(() => setSaveState("idle"), 1500)
    }
  }, [setEvent, setSaveState, setReadinessRefreshKey])

  useEventRealtime({ eventId, onChange: onRealtimeChange })

  function go(next: EventSetupStep) {
    router.push(`/orgs/${orgId}/events/${eventId}/edit?step=${next}`)
  }

  function handleSaving() {
    setSaveState("saving")
    if (readinessTimer.current) clearTimeout(readinessTimer.current)
    readinessTimer.current = setTimeout(() => {
      setReadinessRefreshKey((previous) => previous + 1)
    }, 600)
  }

  if (loading) {
    return (
      <div className="flex min-h-64 items-center justify-center p-6">
        <p className="font-mono text-[12px] uppercase tracking-wider text-ink-3">Loading event setup…</p>
      </div>
    )
  }

  if (!event) {
    return (
      <div className="mx-auto max-w-md p-6">
        <Card className="border-danger/30">
          <CardBody className="flex flex-col gap-2 p-5">
            <h2 className="text-h2">Access denied</h2>
            <p className="text-[13px] text-ink-3">Event not found or you don&apos;t have permission to edit it.</p>
            <Link href={`/orgs/${orgId}/events`} className="text-[13px] text-accent underline-offset-4 hover:underline">
              Back to events
            </Link>
          </CardBody>
        </Card>
      </div>
    )
  }

  return (
    <div className={`${styles.root} flex min-h-full flex-col bg-bg`}>
      <header className="border-b border-line bg-surface px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-7xl">
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <Link
                href={`/orgs/${orgId}/events/${eventId}`}
                aria-label="Back to event dashboard"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-ink-3 transition-colors hover:border-line-2 hover:bg-bg hover:text-ink"
              >
                <Icon name="chevL" size={16} />
              </Link>
              <div className="min-w-0 flex flex-col gap-0.5">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-3">Event setup</p>
                <h1 className="truncate text-[16px] font-semibold text-ink">{event.title ?? "Untitled event"}</h1>
                <p aria-live="polite" className="font-mono text-[10px] uppercase tracking-wider text-ink-3">
                  {event.status ?? "draft"}
                  {saveState === "saving" && " · Saving…"}
                  {saveState === "saved" && " · Saved"}
                  {saveState === "error" && " · Save failed"}
                </p>
              </div>
            </div>

            <Chip size="sm" variant="muted" className="shrink-0 font-mono uppercase tracking-wider">
              Step {stageIndex + 1} of {EVENT_SETUP_STAGES.length}
            </Chip>
          </div>

          <nav aria-label="Event setup steps" className="no-scrollbar -mx-1 mt-4 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {EVENT_SETUP_STAGES.map((wizardStep, index) => {
              const selected = wizardStep.key === stage

              return (
                <button
                  key={wizardStep.key}
                  type="button"
                  aria-current={selected ? "step" : undefined}
                  onClick={() => go(wizardStep.entry)}
                  className={[
                    "inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors",
                    selected
                      ? "border-ink bg-ink text-surface"
                      : "border-line-2 bg-surface text-ink-3 hover:bg-bg hover:text-ink",
                  ].join(" ")}
                >
                  <span className={`font-mono text-[10px] ${selected ? "text-surface/70" : "text-ink-4"}`}>
                    {index + 1}
                  </span>
                  {wizardStep.label}
                </button>
              )
            })}
          </nav>
          {relatedSteps.length > 1 && (
            <nav aria-label={stage === "details" ? "Event detail sections" : "Ticket setup sections"} className="mt-3 flex flex-wrap items-center gap-3">
              {relatedSteps.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => go(item.key)}
                  aria-current={item.key === step ? "page" : undefined}
                  className="rounded px-1 py-1 text-sm text-ink-3 underline-offset-4 hover:underline aria-[current=page]:font-semibold aria-[current=page]:text-ink"
                >
                  {item.key === "basics" ? "Core details" : item.label}
                </button>
              ))}
              {stage === "details" && (
                <Link href={`/orgs/${orgId}/events/${eventId}/guide`} className="px-1 py-1 text-sm text-ink-3 underline-offset-4 hover:underline">
                  Attendee guide
                </Link>
              )}
            </nav>
          )}
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-7xl gap-6 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <Card>
          <CardBody className="p-5 sm:p-6">
            <DuplicateEventNotice eventId={eventId} refreshKey={readinessRefreshKey} />
            {step === "basics" && (
              <div className="divide-y divide-line">
                <div className="pb-6">
                  <BasicsStep event={event} onSaving={handleSaving} onError={() => setSaveState("error")} />
                </div>
                <section aria-label="Event dates" className="py-6">
                  <h2 className="mb-3 text-h3">Dates</h2>
                  <ScheduleStep eventId={eventId} onSaving={handleSaving} />
                </section>
                <section aria-label="Event venue" className="pt-6">
                  <h2 className="mb-3 text-h3">Venue</h2>
                  <VenueStep eventId={eventId} onSaving={handleSaving} />
                </section>
              </div>
            )}
            {step === "lineup" && <LineupStep eventId={eventId} onSaving={handleSaving} />}
            {step === "schedule" && <ScheduleStep eventId={eventId} onSaving={handleSaving} />}
            {step === "venue" && <VenueStep eventId={eventId} onSaving={handleSaving} />}
            {step === "sponsors" && <SponsorsStep eventId={eventId} onSaving={handleSaving} />}
            {step === "tickets" && <TicketsStep eventId={eventId} onSaving={handleSaving} />}
            {step === "policies" && <PoliciesStep eventId={eventId} onSaving={handleSaving} />}
            {step === "publish" && <PublishStep key={eventId} event={event} orgId={orgId} onSaving={handleSaving} />}
            {stage !== "review" && (
              <div className="mt-6 flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[13px] text-ink-3">Save any changes above before continuing.</p>
                <button
                  type="button"
                  onClick={() => go(stage === "details" ? "tickets" : "publish")}
                  className="inline-flex items-center justify-center gap-2 rounded-md bg-ink px-4 py-2 text-sm font-semibold text-surface"
                >
                  {stage === "details" ? "Continue to tickets" : "Review & publish"}
                  <Icon name="arrowR" size={16} />
                </button>
              </div>
            )}
          </CardBody>
        </Card>

        <EventReadinessPanel orgId={orgId} eventId={eventId} refreshKey={readinessRefreshKey} />
      </main>
    </div>
  )
}
