import "server-only"

import type { EnvSnapshot } from "@/lib/integrations/catalog"
import { hasRequiredSettings, resolveChannel } from "@/lib/integrations/runtime"

import type { ChannelResult } from "./types"
import { uatPhoneRecipientAllowed } from "./uat-recipient-guard"

// SMS channel adapter — the fallback for buyers without WhatsApp / on basic
// devices. Provider is selected via SMS_PROVIDER:
//   "twilio"        — Twilio
//   "africastalking"— Africa's Talking (SADC coverage)
//   "clickatell"    — Clickatell
// Credentials in SMS_API_KEY (+ provider-specific extras). When unconfigured
// the adapter reports `skipped` so delivery never fails.
//
// The provider and its settings can also be chosen in the admin console
// (Integrations): a provider switched on there wins over SMS_PROVIDER, and its
// saved values win over the environment (lib/integrations/runtime.ts).
//
// Messages carry a short secure ticket link (not a QR image) and stay compact
// for basic-device compatibility (the dispatcher renders an SMS-safe template).

export interface SmsMessage {
  to: string // E.164 phone
  body: string
}

export async function isSmsConfigured(): Promise<boolean> {
  const resolved = await resolveChannel("sms")
  return Boolean(resolved && hasRequiredSettings(resolved))
}

function e164(to: string): string {
  const d = to.replace(/[^0-9]/g, "")
  return `+${d}`
}

/**
 * One sender per SMS_PROVIDER value. The keys match the selector values in
 * the integrations catalog (lib/integrations/catalog.ts); the consistency test
 * fails if a catalog provider has no sender here.
 */
type SmsSender = (message: SmsMessage, apiKey: string, env: EnvSnapshot) => Promise<ChannelResult>

export const SMS_SENDERS: Record<string, SmsSender | undefined> = {
  twilio: (message, apiKey, env) => sendViaTwilio(message, apiKey, env),
  africastalking: (message, apiKey, env) => sendViaAfricasTalking(message, apiKey, env),
  clickatell: (message, apiKey) => sendViaClickatell(message, apiKey),
}

export async function sendSms(message: SmsMessage): Promise<ChannelResult> {
  // UAT holds real customer numbers copied from production: never message them.
  if (!uatPhoneRecipientAllowed(message.to)) {
    return { status: "skipped", reason: "UAT: number is not on UAT_PHONE_ALLOWLIST", provider: "sms" }
  }
  const resolved = await resolveChannel("sms")
  const provider = resolved?.integration.selectedBy?.value ?? process.env.SMS_PROVIDER ?? "sms"
  const apiKey = resolved?.env.SMS_API_KEY?.trim()

  if (!resolved || !apiKey) {
    return { status: "skipped", reason: "SMS provider not configured", provider }
  }

  try {
    const send = Object.prototype.hasOwnProperty.call(SMS_SENDERS, provider) ? SMS_SENDERS[provider] : undefined
    if (!send) {
      return { status: "skipped", reason: `Unknown SMS_PROVIDER: ${provider}`, provider }
    }
    return await send(message, apiKey, resolved.env)
  } catch (error: any) {
    return { status: "failed", error: error?.message ?? "sms send failed", provider }
  }
}

// --- Twilio ---------------------------------------------------------------
async function sendViaTwilio(message: SmsMessage, authToken: string, env: EnvSnapshot): Promise<ChannelResult> {
  const provider = "twilio"
  const sid = env.TWILIO_ACCOUNT_SID
  const from = env.SMS_FROM // e.g. +12025550123 or an alphanumeric sender id
  if (!sid || !from) {
    return { status: "skipped", reason: "TWILIO_ACCOUNT_SID / SMS_FROM not set", provider }
  }
  const form = new URLSearchParams({ From: from, To: e164(message.to), Body: message.body })
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${authToken}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    return { status: "failed", error: `twilio ${res.status}: ${body.slice(0, 200)}`, provider }
  }
  const data = (await res.json().catch(() => ({}))) as { sid?: string }
  return { status: "sent", ref: data.sid ?? null, provider }
}

// --- Africa's Talking -----------------------------------------------------
async function sendViaAfricasTalking(message: SmsMessage, apiKey: string, env: EnvSnapshot): Promise<ChannelResult> {
  const provider = "africastalking"
  const username = env.AT_USERNAME
  if (!username) {
    return { status: "skipped", reason: "AT_USERNAME not set", provider }
  }
  const form = new URLSearchParams({ username, to: e164(message.to), message: message.body })
  if (env.SMS_FROM) form.set("from", env.SMS_FROM)
  const res = await fetch("https://api.africastalking.com/version1/messaging", {
    method: "POST",
    headers: { apiKey, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    return { status: "failed", error: `africastalking ${res.status}: ${body.slice(0, 200)}`, provider }
  }
  const data = (await res.json().catch(() => ({}))) as {
    SMSMessageData?: { Recipients?: Array<{ messageId?: string }> }
  }
  return { status: "sent", ref: data.SMSMessageData?.Recipients?.[0]?.messageId ?? null, provider }
}

// --- Clickatell -----------------------------------------------------------
async function sendViaClickatell(message: SmsMessage, apiKey: string): Promise<ChannelResult> {
  const provider = "clickatell"
  const res = await fetch("https://platform.clickatell.com/messages", {
    method: "POST",
    headers: { Authorization: apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ messages: [{ channel: "sms", to: e164(message.to), content: message.body }] }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    return { status: "failed", error: `clickatell ${res.status}: ${body.slice(0, 200)}`, provider }
  }
  const data = (await res.json().catch(() => ({}))) as { messages?: Array<{ apiMessageId?: string }> }
  return { status: "sent", ref: data.messages?.[0]?.apiMessageId ?? null, provider }
}
