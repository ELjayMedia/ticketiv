"use client"

import type React from "react"

import { useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { requestPhonePasswordResetAction, verifyPhonePasswordResetAction } from "@/app/(auth)/actions"
import { Button } from "@/components/quiet/ui/button"
import { FormField } from "@/components/quiet/ui/form"
import { Icon } from "@/components/quiet/ui/icon"
import { Logo } from "@/components/Logo"
import { authLinkErrorMessage } from "@/lib/auth/auth-link-errors"
import { buildTicketivPublicUrl } from "@/lib/public-url"
import { createClient } from "@/lib/supabase"

export default function ForgotPasswordPage() {
  const [method, setMethod] = useState<"email" | "phone">("email")
  const [email, setEmail] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [success, setSuccess] = useState(false)

  useEffect(() => {
    // Read on the client so the page stays statically renderable (no useSearchParams Suspense bailout).
    const message = authLinkErrorMessage(new URLSearchParams(window.location.search).get("error"))
    if (message) setError(message)
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError("")
    setSuccess(false)

    try {
      if (!email.trim()) {
        setError("Please enter your email address")
        return
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      if (!emailRegex.test(email)) {
        setError("Please enter a valid email address")
        return
      }

      const supabase = createClient()

      if (!supabase) {
        setError("Authentication service is not configured")
        return
      }

      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: buildTicketivPublicUrl(
          "/auth/confirm?next=/reset-password",
          window.location.origin,
        ),
      })

      if (resetError) {
        setError(resetError.message || "Failed to send reset email")
        return
      }

      setSuccess(true)
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred")
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-6 py-10">
      <header className="flex items-center justify-between">
        <Link href="/" aria-label="Back to home">
          <Logo />
        </Link>
      </header>

      <section className="flex flex-1 flex-col justify-center pb-24 pt-12">
        <p className="font-mono text-[11px] uppercase tracking-wider text-ink-3">Account recovery</p>
        <h1 className="mt-3 text-[32px] font-semibold leading-[1.05] tracking-tight text-ink">
          Reset your password.
        </h1>
        <p className="mt-3 text-[14px] leading-6 text-ink-3">
          {method === "email"
            ? "Enter the email on your account and we’ll send a secure reset link."
            : "Enter the cellphone number on your account and we’ll text you a six-digit code."}
        </p>

        <div className="mt-6 flex gap-1 rounded-[var(--radius-md)] border border-line bg-surface p-1" role="radiogroup" aria-label="Reset with">
          {(["email", "phone"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={method === option}
              onClick={() => { setMethod(option); setError("") }}
              className={
                "flex flex-1 items-center justify-center rounded-[var(--radius)] px-3 py-2 text-[13px] font-semibold transition-colors " +
                (method === option ? "bg-ink text-surface" : "text-ink-3 hover:bg-bg")
              }
            >
              {option === "email" ? "Email" : "Cellphone"}
            </button>
          ))}
        </div>

        {method === "phone" ? (
          <PhoneReset />
        ) : success ? (
          <div className="mt-8 flex items-start gap-3 rounded-[var(--radius-md)] border border-line bg-bg p-4">
            <Icon name="check" size={16} className="mt-0.5 text-success" />
            <div className="flex flex-col gap-1">
              <p className="text-[14px] font-semibold text-ink">Reset link sent.</p>
              <p className="text-[13px] text-ink-3">
                If an account exists for that email, a reset link is on its way. It works once and expires after an hour — check your spam folder if it does not arrive.
              </p>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-5">
            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger-soft px-3 py-2.5 text-[12px] text-danger">
                <Icon name="close" size={14} className="mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <FormField
              label="Email"
              type="email"
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={loading}
              autoComplete="email"
              required
            />

            <Button type="submit" variant="primary" size="md" disabled={loading} block>
              {loading ? "Sending reset link…" : "Send reset link"}
            </Button>
          </form>
        )}

        <Link
          href="/login"
          className="mt-8 inline-flex items-center gap-1.5 self-start text-[13px] text-ink-3 underline-offset-4 hover:underline"
        >
          <Icon name="chevL" size={14} />
          Back to login
        </Link>
      </section>
    </main>
  )
}

/** Cellphone accounts: text a code, check it, then set a new password. */
function PhoneReset() {
  const router = useRouter()
  const [phone, setPhone] = useState("")
  const [code, setCode] = useState("")
  const [sent, setSent] = useState<string | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  async function sendCode(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError("")
    const result = await requestPhonePasswordResetAction(phone)
    setLoading(false)
    if (result.ok) setSent(result.message)
    else setError(result.message)
  }

  async function checkCode(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError("")
    const result = await verifyPhonePasswordResetAction(phone, code)
    if (result.ok) {
      router.push("/reset-password")
      return
    }
    setLoading(false)
    setError(result.message ?? "That code didn’t work. Try again.")
  }

  return (
    <form onSubmit={sent ? checkCode : sendCode} className="mt-6 flex flex-col gap-5">
      {sent && (
        <div role="status" className="rounded-[var(--radius-md)] border border-line bg-bg px-3 py-2.5 text-[12px] text-ink-2">{sent}</div>
      )}
      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger-soft px-3 py-2.5 text-[12px] text-danger">
          <Icon name="close" size={14} className="mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      <FormField
        label="Cellphone number"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        placeholder="7612 3456"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        disabled={loading || !!sent}
        required
      />
      {sent && (
        <FormField
          label="Code from the SMS"
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123456"
          maxLength={7}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          disabled={loading}
          autoFocus
          required
        />
      )}
      <Button type="submit" variant="primary" size="md" disabled={loading} block>
        {sent ? (loading ? "Checking…" : "Continue to new password") : loading ? "Sending code…" : "Text me a code"}
      </Button>
      {sent && (
        <button type="button" className="self-start text-[13px] text-ink-3 underline-offset-4 hover:underline" onClick={() => { setSent(null); setCode("") }}>
          Use a different number
        </button>
      )}
    </form>
  )
}
