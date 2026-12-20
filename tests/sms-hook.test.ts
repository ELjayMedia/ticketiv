import { createHmac } from "node:crypto"
import { describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { smsCodeMessage, verifySmsHookRequest } from "@/lib/auth/sms-hook"

const keyBytes = Buffer.from("test-hook-secret-bytes")
const secret = `v1,whsec_${keyBytes.toString("base64")}`
const now = 1_800_000_000

function sign(id: string, timestamp: string, body: string) {
  return `v1,${createHmac("sha256", keyBytes).update(`${id}.${timestamp}.${body}`).digest("base64")}`
}

describe("Supabase Send SMS hook signature", () => {
  const body = JSON.stringify({ user: { phone: "26876123456" }, sms: { otp: "123456" } })
  const ts = String(now)

  it("accepts a correctly signed, fresh request", () => {
    expect(verifySmsHookRequest({ id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body), body }, secret, now)).toBe(true)
  })
  it("accepts when one of several signatures matches", () => {
    const signature = `v1,AAAA ${sign("msg_1", ts, body)}`
    expect(verifySmsHookRequest({ id: "msg_1", timestamp: ts, signature, body }, secret, now)).toBe(true)
  })
  it("refuses a tampered body, a stale timestamp, a missing secret or headers", () => {
    const signature = sign("msg_1", ts, body)
    expect(verifySmsHookRequest({ id: "msg_1", timestamp: ts, signature, body: body.replace("123456", "000000") }, secret, now)).toBe(false)
    expect(verifySmsHookRequest({ id: "msg_1", timestamp: ts, signature, body }, secret, now + 600)).toBe(false)
    expect(verifySmsHookRequest({ id: "msg_1", timestamp: ts, signature, body }, undefined, now)).toBe(false)
    expect(verifySmsHookRequest({ id: null, timestamp: ts, signature, body }, secret, now)).toBe(false)
  })
  it("texts the code with no link", () => {
    expect(smsCodeMessage("123456")).toMatch(/^123456 is your Ticketiv code/)
    expect(smsCodeMessage("123456")).not.toMatch(/https?:/)
  })
})
