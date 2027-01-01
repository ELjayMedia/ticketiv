"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { FormField } from "@/components/quiet/ui/form"
import { Button } from "@/components/quiet/ui/button"
import { Card, CardBody } from "@/components/quiet/ui/card"
import { purchaseLimitInputValue } from "@/lib/tickets/purchase-limits"
import { TicketPaymentMethodsField, useTicketPaymentOptions } from "@/components/organizer/ticket-payment-methods-field"
import { TicketFeePreview } from "@/components/organizer/ticket-fee-preview"
import { NO_PLATFORM_FEE, type PlatformFeeRate } from "@/lib/fees/platform-fee"

type SalesStatus = "on_sale" | "paused" | "sold_out" | "hidden"

interface TicketTypeFormProps {
  orgId: string
  eventId: string
  ticketTypeId?: string
  /** TICK-568 — live platform fee, for the "you receive" line under the price. */
  feeRate?: PlatformFeeRate
  defaultValues?: {
    name: string
    price_cents: number
    quota: number
    per_user_limit: number | null
    sales_status?: string
    currency?: string | null
    payment_providers?: string[] | null
  }
}

export function TicketTypeForm({
  orgId,
  eventId,
  ticketTypeId,
  feeRate = NO_PLATFORM_FEE,
  defaultValues,
}: TicketTypeFormProps) {
  const router = useRouter()
  const isEdit = Boolean(ticketTypeId)

  const [name, setName] = useState(defaultValues?.name ?? "")
  const [price, setPrice] = useState(
    defaultValues?.price_cents != null
      ? (defaultValues.price_cents / 100).toFixed(2)
      : ""
  )
  const [quota, setQuota] = useState(
    defaultValues?.quota != null ? String(defaultValues.quota) : ""
  )
  const [perUserLimit, setPerUserLimit] = useState(
    purchaseLimitInputValue(defaultValues?.per_user_limit)
  )
  const [salesStatus, setSalesStatus] = useState<SalesStatus>(
    (defaultValues?.sales_status as SalesStatus) ?? "on_sale"
  )
  const [paymentProviders, setPaymentProviders] = useState<string[]>(defaultValues?.payment_providers ?? [])
  const paymentOptions = useTicketPaymentOptions(eventId)
  const currency = defaultValues?.currency ?? "SZL"
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)

    try {
      let res: Response

      if (isEdit) {
        res = await fetch(`/api/events/${eventId}/tickets/${ticketTypeId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name.trim(),
            price: parseFloat(price),
            quota: parseInt(quota, 10),
            per_user_limit: perUserLimit,
            sales_status: salesStatus,
            payment_providers: paymentProviders,
          }),
        })
      } else {
        res = await fetch("/api/ticket-types", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event_id: eventId,
            name: name.trim(),
            price_cents: Math.round(parseFloat(price) * 100),
            quota: parseInt(quota, 10),
            per_user_limit: perUserLimit,
            currency,
            channels: [],
            payment_providers: paymentProviders,
          }),
        })
      }

      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setError(body.error ?? "Something went wrong.")
        return
      }

      router.push(`/orgs/${orgId}/events/${eventId}/tickets`)
      router.refresh()
    } catch {
      setError("Network error. Please try again.")
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex max-w-lg flex-col gap-4">
      <Card>
        <CardBody className="flex flex-col gap-4">
          <FormField
            label="Ticket name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. General Admission"
            required
          />
          <FormField
            label="Price (SZL)"
            type="number"
            min="0"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="0.00"
            required
          />
          <TicketFeePreview price={price} rate={feeRate} />
          <FormField
            label="Capacity"
            type="number"
            min="1"
            value={quota}
            onChange={(e) => setQuota(e.target.value)}
            placeholder="100"
            required
          />
          <FormField
            label="Per-buyer limit (optional)"
            type="number"
            min="1"
            value={perUserLimit}
            onChange={(e) => setPerUserLimit(e.target.value)}
            placeholder="No limit"
          />
          {isEdit && (
            <label className="flex flex-col gap-1">
              <span className="text-label">Sales status</span>
              <select
                value={salesStatus}
                onChange={(e) => setSalesStatus(e.target.value as SalesStatus)}
                className="rounded-md border border-line-2 bg-surface px-3 py-2.5 text-[14px] font-medium text-ink outline-none transition-shadow duration-100 focus:border-accent focus:ring-[3px] focus:ring-accent-soft"
              >
                <option value="on_sale">On sale</option>
                <option value="paused">Paused</option>
                <option value="sold_out">Sold out</option>
                <option value="hidden">Hidden</option>
              </select>
            </label>
          )}
          <TicketPaymentMethodsField
            data={paymentOptions}
            value={paymentProviders}
            onChange={setPaymentProviders}
            currency={currency}
            disabled={loading}
          />
          {error && <p className="text-sm text-danger">{error}</p>}
        </CardBody>
      </Card>

      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="md"
          onClick={() => router.back()}
        >
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="md" disabled={loading}>
          {loading ? "Saving…" : isEdit ? "Save changes" : "Create ticket type"}
        </Button>
      </div>
    </form>
  )
}
