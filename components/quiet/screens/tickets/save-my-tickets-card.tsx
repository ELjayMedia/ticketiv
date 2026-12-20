"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/quiet/ui/button"
import { Card, CardBody } from "@/components/quiet/ui/card"
import { FormField } from "@/components/quiet/ui/form"
import { Icon } from "@/components/quiet/ui/icon"
import { confirmPhoneClaimAction, requestEmailClaimAction, requestPhoneClaimAction } from "@/app/(consumer)/tickets/claim-actions"

// TICK-78 — "Create your account" prompt for guest (anonymous) buyers, on the
// order confirmation and My Tickets. The guest session's user becomes the
// account, so every order it owns stays attached. Email confirms by link;
// a cellphone confirms with an SMS code, then the password is set here.
// The parent page only renders this for anonymous users.

type Method = "email" | "phone"

export function SaveMyTicketsCard({
  defaultEmail = "",
  defaultPhone = "",
  phoneSignupAvailable = false,
}: {
  defaultEmail?: string
  defaultPhone?: string
  /** SMS codes can be sent, so a cellphone account is offered. */
  phoneSignupAvailable?: boolean
}) {
  const router = useRouter()
  const [method, setMethod] = React.useState<Method>(
    phoneSignupAvailable && defaultPhone && !defaultEmail ? "phone" : "email",
  )
  const [email, setEmail] = React.useState(defaultEmail)
  const [phone, setPhone] = React.useState(defaultPhone)
  const [codeSentTo, setCodeSentTo] = React.useState<string | null>(null)
  const [code, setCode] = React.useState("")
  const [password, setPassword] = React.useState("")
  const [pending, setPending] = React.useState(false)
  const [result, setResult] = React.useState<{ ok: boolean; message: string } | null>(null)
  const [done, setDone] = React.useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (pending) return
    setPending(true)
    setResult(null)
    try {
      if (method === "email") {
        const res = await requestEmailClaimAction(email)
        if (res.ok) setDone(res.message)
        else setResult(res)
      } else if (!codeSentTo) {
        const res = await requestPhoneClaimAction(phone)
        if (res.ok && res.phone) setCodeSentTo(res.phone)
        setResult(res)
      } else {
        const res = await confirmPhoneClaimAction(codeSentTo, code, password)
        if (res.ok) {
          setDone(res.message)
          router.refresh()
        } else setResult(res)
      }
    } finally {
      setPending(false)
    }
  }

  if (done) {
    return (
      <Card>
        <CardBody className="flex items-start gap-3 p-5">
          <Icon name="check" size={18} className="mt-0.5 text-accent" />
          <div className="flex flex-col gap-1">
            <p className="text-[14px] font-semibold text-ink">{method === "email" ? "Almost there" : "Account created"}</p>
            <p className="text-[13px] text-ink-3">{done}</p>
          </div>
        </CardBody>
      </Card>
    )
  }

  return (
    <Card>
      <CardBody className="flex flex-col gap-3 p-5">
        <div className="flex items-start gap-3">
          <Icon name="ticket" size={18} className="mt-0.5 text-ink-3" />
          <div className="flex flex-col gap-1">
            <p className="text-[14px] font-semibold text-ink">Keep your tickets in an account</p>
            <p className="text-[13px] text-ink-3">
              Open them on any device, transfer them, and find them again next time. Use the
              {phoneSignupAvailable ? " email or cellphone" : " email"} you checked out with.
            </p>
          </div>
        </div>

        {phoneSignupAvailable && !codeSentTo && (
          <div className="flex gap-1 rounded-[var(--radius-md)] border border-line bg-surface p-1" role="radiogroup" aria-label="Create the account with">
            {(["email", "phone"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={method === option}
                onClick={() => { setMethod(option); setResult(null) }}
                className={
                  "flex flex-1 items-center justify-center rounded-[var(--radius)] px-3 py-1.5 text-[13px] font-semibold transition-colors " +
                  (method === option ? "bg-ink text-surface" : "text-ink-3 hover:bg-bg")
                }
              >
                {option === "email" ? "Email" : "Cellphone"}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={submit} className="flex flex-col gap-3">
          {method === "email" ? (
            <FormField
              label="Email address"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={pending}
              hint="We'll email you a link to confirm it, then you choose a password."
              required
            />
          ) : (
            <FormField
              label="Cellphone number"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="7612 3456"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={pending || !!codeSentTo}
              required
            />
          )}
          {codeSentTo && (
            <>
              <FormField
                label="Code from the SMS"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                maxLength={7}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={pending}
                autoFocus
                required
              />
              <FormField
                label="Choose a password"
                type="password"
                autoComplete="new-password"
                placeholder="At least 8 characters"
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={pending}
                required
              />
            </>
          )}
          {result && (
            <p className={"text-[12px] " + (result.ok ? "text-ink-3" : "text-danger")} role={result.ok ? "status" : "alert"}>
              {result.message}
            </p>
          )}
          <Button type="submit" variant="primary" size="md" disabled={pending} block>
            {pending
              ? "Working…"
              : method === "email"
                ? "Email me a link"
                : codeSentTo
                  ? "Create my account"
                  : "Text me a code"}
          </Button>
        </form>
      </CardBody>
    </Card>
  )
}
