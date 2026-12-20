"use client"

import { useRouter } from "next/navigation"
import { useActionState, useEffect, useState, useTransition } from "react"
import posthog from "posthog-js"

import { resendPhoneSignupCodeAction, signupAction, verifyPhoneSignupAction } from "@/app/(auth)/actions"
import { AuthAlert, AuthSteps, AuthSwitchLinks } from "@/components/auth/auth-ui"
import { Button } from "@/components/quiet/ui/button"
import { FormField } from "@/components/quiet/ui/form"
import { Icon } from "@/components/quiet/ui/icon"
import { formatPhoneForDisplay } from "@/lib/auth/identifier"
import { INITIAL_AUTH_STATE } from "@/lib/auth/form-state"

type Method = "email" | "phone"

/**
 * Account sign-up with an email address or a cellphone number. Guests are
 * sent here from their tickets with ?email= or ?phone= so the contact they
 * used at checkout is filled in (and their guest tickets are claimed once
 * that contact is confirmed).
 */
export function SignupForm({
  next,
  defaultEmail = "",
  defaultPhone = "",
  phoneSignupAvailable = true,
}: {
  next?: string | null
  defaultEmail?: string
  defaultPhone?: string
  /** SMS can be sent, so cellphone sign-up is offered. */
  phoneSignupAvailable?: boolean
}) {
  const router = useRouter()
  const [state, formAction, pending] = useActionState(signupAction, INITIAL_AUTH_STATE)
  const [method, setMethod] = useState<Method>(
    phoneSignupAvailable && defaultPhone && !defaultEmail ? "phone" : "email",
  )
  const done = state.status === "success" && state.redirectTo
  const v = state.values ?? {}

  useEffect(() => {
    if (state.status !== "success" || !state.redirectTo) return
    posthog.capture("account_signup_completed", { method })
    router.replace(state.redirectTo)
  }, [state, router, method])

  if (state.status === "check-email") {
    return (
      <div className="flex flex-col gap-6">
        <AuthAlert tone="info">{state.message}</AuthAlert>
        <AuthSwitchLinks mode="signup" />
      </div>
    )
  }

  if (state.status === "verify-phone" && v.phone) {
    return <PhoneCodeStep phone={v.phone} next={v.next ?? next ?? "/"} message={state.message} />
  }

  return (
    <div className="flex flex-col gap-6">
      <AuthSteps badge="Create account" steps={["Your details", method === "phone" ? "Confirm by SMS" : "Confirm by email"]} />

      {phoneSignupAvailable && (
        <div className="flex gap-1 rounded-[var(--radius-md)] border border-line bg-surface p-1" role="radiogroup" aria-label="Sign up with">
          {(["email", "phone"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={method === option}
              onClick={() => setMethod(option)}
              className={
                "flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius)] px-3 py-2 text-[13px] font-semibold transition-colors " +
                (method === option ? "bg-ink text-surface" : "text-ink-3 hover:bg-bg")
              }
            >
              {option === "email" ? "Email" : "Cellphone"}
            </button>
          ))}
        </div>
      )}

      <form action={formAction} className="flex flex-col gap-5">
        {next && <input type="hidden" name="next" value={next} />}
        <input type="hidden" name="method" value={method} />
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="First name *" name="firstName" autoComplete="given-name" placeholder="First name" defaultValue={v.firstName ?? ""} maxLength={100} required />
          <FormField label="Surname *" name="surname" autoComplete="family-name" placeholder="Surname" defaultValue={v.surname ?? ""} maxLength={100} required />
        </div>
        {method === "email" ? (
          <FormField key="email" label="Email address *" name="email" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" defaultValue={v.email ?? defaultEmail} required />
        ) : (
          <FormField
            key="phone"
            label="Cellphone number *"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="7612 3456"
            defaultValue={v.phone ?? defaultPhone}
            hint="We'll text you a code to confirm it. Eswatini numbers need no country code."
            required
          />
        )}
        <FormField
          label="Password *"
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          minLength={8}
          required
        />

        {state.status === "error" && <AuthAlert tone="error">{state.message}</AuthAlert>}

        <Button type="submit" variant="primary" size="md" disabled={pending || !!done} block>
          {pending || done ? "Creating account…" : "Create account"}
          <Icon name="arrowR" size={14} />
        </Button>
      </form>

      <AuthSwitchLinks mode="signup" />
    </div>
  )
}

function PhoneCodeStep({ phone, next, message }: { phone: string; next: string; message?: string }) {
  const router = useRouter()
  const [state, formAction, pending] = useActionState(verifyPhoneSignupAction, INITIAL_AUTH_STATE)
  const [resent, setResent] = useState<{ ok: boolean; message: string } | null>(null)
  const [resending, startResend] = useTransition()
  const done = state.status === "success" && state.redirectTo

  useEffect(() => {
    if (state.status !== "success" || !state.redirectTo) return
    posthog.capture("account_signup_completed", { method: "phone" })
    router.replace(state.redirectTo)
  }, [state, router])

  const error = state.status === "verify-phone" || state.status === "error" ? state.message : null

  return (
    <div className="flex flex-col gap-6">
      <AuthSteps badge="Create account" steps={["Your details", "Confirm by SMS"]} />
      <AuthAlert tone="info">
        {message ?? "We sent a six-digit code to your cellphone."}{" "}
        <span className="font-mono">{formatPhoneForDisplay(phone)}</span>
      </AuthAlert>
      <form action={formAction} className="flex flex-col gap-5">
        <input type="hidden" name="phone" value={phone} />
        <input type="hidden" name="next" value={next} />
        <FormField
          label="Code from the SMS *"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          placeholder="123456"
          autoFocus
          required
        />
        {error && <AuthAlert tone="error">{error}</AuthAlert>}
        {resent && <AuthAlert tone={resent.ok ? "info" : "error"}>{resent.message}</AuthAlert>}
        <Button type="submit" variant="primary" size="md" disabled={pending || !!done} block>
          {pending || done ? "Checking…" : "Confirm and continue"}
          <Icon name="arrowR" size={14} />
        </Button>
      </form>
      <button
        type="button"
        className="self-start text-[13px] text-ink-3 underline-offset-4 hover:underline disabled:opacity-60"
        disabled={resending}
        onClick={() => startResend(async () => setResent(await resendPhoneSignupCodeAction(phone)))}
      >
        {resending ? "Sending…" : "Send the code again"}
      </button>
    </div>
  )
}
