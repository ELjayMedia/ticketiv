"use client"

import * as React from "react"

import { trackBuyerFunnel } from "@/components/analytics/buyer-funnel"

export interface CheckoutProviderMethod {
  id: "paystack" | "momo" | "deltapay"
  label: string
  sub: string
  type: "card" | "mobile_money"
}

const PAYMENT_PROVIDER_COOKIE = "ticketiv_payment_provider"

function writeProviderCookie(provider: string) {
  const secure = window.location.protocol === "https:" ? "; Secure" : ""
  document.cookie = `${PAYMENT_PROVIDER_COOKIE}=${encodeURIComponent(provider)}; Path=/; Max-Age=1800; SameSite=Lax${secure}`
}

interface CheckoutPaymentPicker {
  methods: ReadonlyArray<CheckoutProviderMethod>
  selectedProvider: string
  selectProvider: (id: CheckoutProviderMethod["id"]) => void
}

const CheckoutPaymentPickerContext = React.createContext<CheckoutPaymentPicker | null>(null)

export function CheckoutProviderBridge({
  methods,
  eventId,
  eventSlug,
  showDesktopPicker = false,
  children,
}: {
  methods: ReadonlyArray<CheckoutProviderMethod>
  eventId: string
  eventSlug: string
  showDesktopPicker?: boolean
  children: React.ReactNode
}) {
  const rootRef = React.useRef<HTMLDivElement>(null)
  const [selectedProvider, setSelectedProvider] = React.useState(methods[0]?.id ?? "")

  React.useEffect(() => {
    const next = methods.some((method) => method.id === selectedProvider)
      ? selectedProvider
      : methods[0]?.id ?? ""
    if (next !== selectedProvider) setSelectedProvider(next)
  }, [methods, selectedProvider])

  React.useEffect(() => {
    if (!selectedProvider) return
    writeProviderCookie(selectedProvider)
    trackBuyerFunnel("payment_method_selected", {
      event_id: eventId,
      event_slug: eventSlug,
      provider: selectedProvider,
      surface: showDesktopPicker ? "desktop_checkout" : "mobile_checkout",
    })
  }, [eventId, eventSlug, selectedProvider, showDesktopPicker])

  React.useEffect(() => {
    const root = rootRef.current
    if (!root) return

    const onChange = (event: Event) => {
      const input = event.target as HTMLInputElement | null
      if (!input || input.name !== "payment") return
      if (!methods.some((method) => method.id === input.value)) return
      setSelectedProvider(input.value as CheckoutProviderMethod["id"])
    }

    root.addEventListener("change", onChange)

    return () => {
      root.removeEventListener("change", onChange)
    }
  }, [methods])

  const picker = React.useMemo(
    () => ({ methods, selectedProvider, selectProvider: setSelectedProvider }),
    [methods, selectedProvider]
  )

  return (
    <div ref={rootRef}>
      {showDesktopPicker ? (
        <CheckoutPaymentPickerContext.Provider value={picker}>
          {children}
        </CheckoutPaymentPickerContext.Provider>
      ) : (
        children
      )}
    </div>
  )
}

/** Methods offered by the enclosing desktop bridge; empty elsewhere. */
export function useCheckoutPaymentMethods(): ReadonlyArray<CheckoutProviderMethod> {
  return React.useContext(CheckoutPaymentPickerContext)?.methods ?? []
}

/** The method selected in the enclosing desktop bridge; null elsewhere. */
export function useCheckoutSelectedProvider(): CheckoutProviderMethod["id"] | null {
  const picker = React.useContext(CheckoutPaymentPickerContext)
  return picker?.methods.find((method) => method.id === picker.selectedProvider)?.id ?? null
}

/**
 * Desktop payment-method choices. Rendered by DesktopCheckout inside its form
 * column; the bridge above owns the selection, the provider cookie and the
 * funnel event. Renders nothing outside a desktop bridge or with no methods.
 */
export function DesktopPaymentMethodPicker() {
  const picker = React.useContext(CheckoutPaymentPickerContext)
  if (!picker || picker.methods.length === 0) return null
  const { methods, selectedProvider, selectProvider } = picker

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {methods.map((method) => {
        const selected = selectedProvider === method.id
        return (
          <button
            key={method.id}
            type="button"
            aria-pressed={selected}
            onClick={() => selectProvider(method.id)}
            className={
              "flex items-start gap-3 rounded-[var(--radius-md)] border p-3 text-left transition-colors " +
              (selected
                ? "border-accent bg-accent-soft"
                : "border-line bg-surface hover:border-line-2")
            }
          >
            <span
              className={
                "mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 bg-surface " +
                (selected ? "border-accent" : "border-line-2")
              }
            >
              {selected && <span className="h-2 w-2 rounded-full bg-accent" />}
            </span>
            <span className="flex flex-col">
              <span className="text-[14px] font-semibold">{method.label}</span>
              <span className="font-mono text-[11px] text-ink-3">{method.sub}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
