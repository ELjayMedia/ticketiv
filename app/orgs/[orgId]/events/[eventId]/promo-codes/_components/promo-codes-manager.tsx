"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/quiet/ui/button"
import { Card, CardBody, CardDivider } from "@/components/quiet/ui/card"
import { Chip } from "@/components/quiet/ui/chip"
import { FormField } from "@/components/quiet/ui/form"
import { formatPrice } from "@/lib/format"
import type { PromoCodeInput, PromoDiscountType } from "@/lib/promo-codes/organizer"
import { savePromoCodeAction, setPromoCodeActiveAction } from "../actions"

export interface PromoCodeRow {
  id: string
  code: string
  discountType: PromoDiscountType
  /** Percent, or cents for fixed codes. */
  value: number
  startsAt: string | null
  endsAt: string | null
  maxRedemptions: number | null
  perUserLimit: number | null
  isActive: boolean
  used: number
}

const EMPTY: PromoCodeInput = {
  code: "",
  discountType: "percent",
  value: "",
  startsAt: "",
  endsAt: "",
  maxRedemptions: "",
  perUserLimit: "",
}

function toLocalInput(iso: string | null): string {
  if (!iso) return ""
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function rowToInput(row: PromoCodeRow): PromoCodeInput {
  return {
    code: row.code,
    discountType: row.discountType,
    value: row.discountType === "percent" ? String(row.value) : (row.value / 100).toFixed(2),
    startsAt: toLocalInput(row.startsAt),
    endsAt: toLocalInput(row.endsAt),
    maxRedemptions: row.maxRedemptions != null ? String(row.maxRedemptions) : "",
    perUserLimit: row.perUserLimit != null ? String(row.perUserLimit) : "",
  }
}

function describe(row: PromoCodeRow): string {
  return row.discountType === "percent"
    ? `${row.value}% off`
    : `${formatPrice(row.value, "SZL", { decimals: true })} off`
}

function status(row: PromoCodeRow): { label: string; variant: "active" | "muted" | "default" } {
  if (!row.isActive) return { label: "Off", variant: "muted" }
  const now = Date.now()
  if (row.endsAt && new Date(row.endsAt).getTime() <= now) return { label: "Ended", variant: "muted" }
  if (row.startsAt && new Date(row.startsAt).getTime() > now) return { label: "Scheduled", variant: "default" }
  if (row.maxRedemptions != null && row.used >= row.maxRedemptions) return { label: "Used up", variant: "muted" }
  return { label: "Live", variant: "active" }
}

export function PromoCodesManager({ orgId, eventId, rows }: { orgId: string; eventId: string; rows: PromoCodeRow[] }) {
  const router = useRouter()
  const [editing, setEditing] = useState<string | "new" | null>(rows.length === 0 ? "new" : null)
  const [form, setForm] = useState<PromoCodeInput>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function openNew() {
    setForm(EMPTY)
    setError(null)
    setEditing("new")
  }

  function openEdit(row: PromoCodeRow) {
    setForm(rowToInput(row))
    setError(null)
    setEditing(row.id)
  }

  function set<K extends keyof PromoCodeInput>(key: K, value: PromoCodeInput[K]) {
    setForm((f) => ({ ...f, [key]: value }))
  }

  function save(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    startTransition(async () => {
      const result = await savePromoCodeAction(orgId, eventId, editing === "new" ? null : editing, form)
      if (!result.ok) {
        setError(result.error)
        return
      }
      setEditing(null)
      router.refresh()
    })
  }

  function toggle(row: PromoCodeRow) {
    setError(null)
    startTransition(async () => {
      const result = await setPromoCodeActiveAction(orgId, eventId, row.id, !row.isActive)
      if (!result.ok) setError(result.error)
      else router.refresh()
    })
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {editing ? (
        <form onSubmit={save}>
          <Card>
            <CardBody className="flex flex-col gap-4">
              <p className="text-h3">{editing === "new" ? "New promo code" : "Edit promo code"}</p>
              <FormField
                label="Code"
                value={form.code}
                onChange={(e) => set("code", e.target.value.toUpperCase())}
                placeholder="e.g. EARLYBIRD"
                maxLength={32}
                required
              />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-label">Discount</span>
                  <select
                    value={form.discountType}
                    onChange={(e) => set("discountType", e.target.value as PromoDiscountType)}
                    className="rounded-md border border-line-2 bg-surface px-3 py-2.5 text-[14px] font-medium text-ink outline-none focus:border-accent focus:ring-[3px] focus:ring-accent-soft"
                  >
                    <option value="percent">Percentage off the order</option>
                    <option value="fixed">Amount off the order (SZL)</option>
                  </select>
                </label>
                <FormField
                  label={form.discountType === "percent" ? "Percent off" : "Amount off (SZL)"}
                  type="number"
                  min="0"
                  step={form.discountType === "percent" ? "1" : "0.01"}
                  max={form.discountType === "percent" ? "100" : undefined}
                  value={form.value}
                  onChange={(e) => set("value", e.target.value)}
                  placeholder={form.discountType === "percent" ? "10" : "20.00"}
                  required
                />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField
                  label="Starts (optional)"
                  type="datetime-local"
                  value={form.startsAt}
                  onChange={(e) => set("startsAt", e.target.value)}
                />
                <FormField
                  label="Ends (optional)"
                  type="datetime-local"
                  value={form.endsAt}
                  onChange={(e) => set("endsAt", e.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField
                  label="Total uses (optional)"
                  type="number"
                  min="1"
                  value={form.maxRedemptions}
                  onChange={(e) => set("maxRedemptions", e.target.value)}
                  placeholder="No limit"
                />
                <FormField
                  label="Uses per buyer (optional)"
                  type="number"
                  min="1"
                  value={form.perUserLimit}
                  onChange={(e) => set("perUserLimit", e.target.value)}
                  placeholder="No limit"
                />
              </div>
              <p className="text-[12px] leading-5 text-ink-3">
                The code applies to every ticket type in this event. The discount comes off what you receive, not
                off Ticketiv&apos;s fee.
              </p>
              {error && <p className="text-sm text-danger">{error}</p>}
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="md" onClick={() => setEditing(null)} disabled={pending}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="md" disabled={pending}>
                  {pending ? "Saving…" : editing === "new" ? "Create code" : "Save changes"}
                </Button>
              </div>
            </CardBody>
          </Card>
        </form>
      ) : (
        <div>
          <Button variant="primary" size="md" onClick={openNew}>
            Add promo code
          </Button>
        </div>
      )}

      {!editing && error && <p className="text-sm text-danger">{error}</p>}

      {rows.length > 0 && (
        <Card>
          <CardBody className="flex flex-col gap-0 p-0">
            {rows.map((row, i) => {
              const s = status(row)
              return (
                <div key={row.id}>
                  {i > 0 && <CardDivider />}
                  <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[14px] font-semibold text-ink">{row.code}</span>
                        <Chip variant={s.variant}>{s.label}</Chip>
                      </div>
                      <span className="text-[12px] text-ink-3">
                        {describe(row)} · used {row.used}
                        {row.maxRedemptions != null ? ` of ${row.maxRedemptions}` : ""}
                        {row.endsAt ? ` · ends ${new Date(row.endsAt).toLocaleString("en-SZ", { dateStyle: "medium", timeStyle: "short" })}` : ""}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" onClick={() => openEdit(row)} disabled={pending}>
                        Edit
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => toggle(row)} disabled={pending}>
                        {row.isActive ? "Switch off" : "Switch on"}
                      </Button>
                    </div>
                  </div>
                </div>
              )
            })}
          </CardBody>
        </Card>
      )}
    </div>
  )
}
