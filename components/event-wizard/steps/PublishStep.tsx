"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Button } from "@/components/quiet/ui/button";
import { Chip } from "@/components/quiet/ui/chip";
import { Icon } from "@/components/quiet/ui/icon"
import { getReadinessAction } from "../readiness-action"


type ReadinessCheck = {
  key: string
  label: string
  complete: boolean
  recommended?: boolean
  hint?: string
  step?: string
}

type ReadinessState = {
  ready: boolean
  checks: ReadinessCheck[]
}

export function PublishStep({ event, orgId, onSaving }: { event: any; orgId: string; onSaving: () => void }) {
  const [currentEvent, setCurrentEvent] = useState(event)
  const [readiness, setReadiness] = useState<ReadinessState | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  const eventId = event.id
  useEffect(() => {
    let cancelled = false

    async function loadPublishState() {
      try {
        const response = await fetch(`/api/events/${eventId}/publish`, { cache: "no-store" })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(payload.error || "Failed to load publish state")
        if (cancelled) return
        setCurrentEvent(payload.event)
        setReadiness(payload.readiness)
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "Failed to load publish state")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadPublishState()
    return () => { cancelled = true }
  }, [eventId])

  async function togglePublish() {
    try {
      setSaving(true)
      setError("")
      onSaving()

      const publish = currentEvent?.status !== "published"
      const response = await fetch(`/api/events/${event.id}/publish`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publish }),
      })

      const payload = await response.json().catch(() => ({}))
      if (payload.readiness) setReadiness(payload.readiness)
      if (!response.ok) throw new Error(payload.error || "Failed to update publish state")

      setCurrentEvent(payload.event)
    } catch (saveError: any) {
      console.error("[event-wizard] Error toggling publish:", saveError)
      setError(saveError?.message || "Failed to update publish state")
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="p-2 text-sm text-ink-3">Loading publish state…</div>

  const published = currentEvent?.status === "published"
  const ready = Boolean(readiness?.ready)
  const blockers = (readiness?.checks ?? []).filter((check) => !check.recommended && !check.complete)
  const firstFix = blockers.map((item) => getReadinessAction(item, orgId, event.id)).find(Boolean)

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">Publish event</h2>
        <p className="mt-1 text-sm text-ink-3">
          The readiness checklist alongside the wizard is the single source of truth for going live.
        </p>
      </div>

      <div className="rounded-lg border p-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-medium">Public availability</h3>
              <Chip size="sm" variant={published ? "accent" : "muted"}>{published ? "Published" : "Draft"}</Chip>
              <Chip size="sm" variant={ready ? "accent" : "default"}>{ready ? "Ready" : `${blockers.length} required left`}</Chip>
            </div>
            <p className="mt-2 text-sm text-ink-3">
              {published
                ? "This event is currently visible through its public event page."
                : ready
                  ? "All required publication checks are complete."
                  : "Complete the remaining required items before publishing."}
            </p>
          </div>

          <Button
            onClick={togglePublish}
            variant={published ? "outline" : "accent"}
            className={published ? "text-danger" : undefined}
            disabled={saving || (!published && !ready)}
          >
            {saving ? "Updating…" : published ? "Unpublish" : "Publish event"}
          </Button>
        </div>
      </div>

      {ready ? (
        <div className="flex items-start gap-3 rounded-lg border border-success/30 bg-success/5 p-4">
          <Icon name="checkCircle" className="mt-0.5 h-5 w-5 shrink-0 text-success" />
          <div>
            <p className="font-medium">Required setup complete</p>
            <p className="mt-1 text-sm text-ink-3">
              Recommended event-day items can still be completed after publishing.
            </p>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-warning/30 bg-warning/5 p-4">
          <div className="flex items-start gap-3">
            <Icon name="alertCircle" className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">Publication is blocked by {blockers.length} required item{blockers.length === 1 ? "" : "s"}</p>
              <p className="mt-1 text-sm text-ink-3">
                Use the Fix actions in the readiness checklist. They open the exact wizard step or workspace screen needed.
              </p>
              {firstFix ? (
                <Link
                  href={firstFix.href}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-warning/30 px-3 py-2 text-sm font-medium text-warning transition-colors hover:bg-warning/10"
                >
                  {firstFix.label}
                  <Icon name="arrowR" className="h-4 w-4" />
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  )
}
