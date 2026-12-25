import "server-only"

import type { EnvSnapshot } from "@/lib/integrations/catalog"
import { hasRequiredSettings, resolveChannel } from "@/lib/integrations/runtime"

import type { ChannelResult } from "./types"
import { uatPhoneRecipientAllowed } from "./uat-recipient-guard"

// WhatsApp channel adapter. Provider is selected via WHATSAPP_PROVIDER:
//   "meta_cloud" — Meta WhatsApp Cloud API (graph.facebook.com)
//   "twilio"     — Twilio WhatsApp
//   "360dialog"  — 360dialog WhatsApp API
// Credentials in WHATSAPP_API_KEY (+ provider-specific extras below). When the
// channel is unconfigured the adapter reports `skipped` so ticket delivery
// never fails — email remains the durable receipt.
//
// The provider and its settings can also be chosen in the admin console
// (Integrations): a provider switched on there wins over WHATSAPP_PROVIDER,
// and its saved values win over the environment (lib/integrations/runtime.ts).
//
// We send a *secure ticket link* (not the QR image) so the live ticket page
// always reflects the current status (transferred / refunded / revoked /
// checked-in) at the gate.
//
// Transactional sends OUTSIDE the 24h customer-service window require an
// approved template. Set WHATSAPP_TEMPLATE (+ WHATSAPP_TEMPLATE_LANG, default
// en) to send a template whose single body parameter is the message text;
// otherwise a plain text message is sent (valid in-session / for testing).

export interface WhatsAppMessage {
  to: string // E.164 phone
  body: string
  /**
   * Public image for a template's IMAGE header (the ticket card). Sent only
   * when WHATSAPP_TEMPLATE_HEADER=image, because Meta rejects header
   * parameters a template doesn't declare.
   */
  headerImageUrl?: string
}

export async function isWhatsAppConfigured(): Promise<boolean> {
  const resolved = await resolveChannel("whatsapp")
  return Boolean(resolved && hasRequiredSettings(resolved))
}

function digits(to: string): string {
  return to.replace(/[^0-9]/g, "")
}

/**
 * One sender per WHATSAPP_PROVIDER value. The keys match the selector values in
 * the integrations catalog (lib/integrations/catalog.ts); the consistency test
 * fails if a catalog provider has no sender here.
 */
type WhatsAppSender = (message: WhatsAppMessage, apiKey: string, env: EnvSnapshot) => Promise<ChannelResult>

export const WHATSAPP_SENDERS: Record<string, WhatsAppSender | undefined> = {
  meta_cloud: (message, apiKey, env) => sendViaMetaCloud(message, apiKey, env),
  twilio: (message, apiKey, env) => sendViaTwilio(message, apiKey, env),
  "360dialog": (message, apiKey, env) => sendVia360dialog(message, apiKey, env),
}

export async function sendWhatsApp(message: WhatsAppMessage): Promise<ChannelResult> {
  // UAT holds real customer numbers copied from production: never message them.
  if (!uatPhoneRecipientAllowed(message.to)) {
    return { status: "skipped", reason: "UAT: number is not on UAT_PHONE_ALLOWLIST", provider: "whatsapp" }
  }
  const resolved = await resolveChannel("whatsapp")
  const provider = resolved?.integration.selectedBy?.value ?? process.env.WHATSAPP_PROVIDER ?? "whatsapp"
  const apiKey = resolved?.env.WHATSAPP_API_KEY?.trim()

  if (!resolved || !apiKey) {
    return { status: "skipped", reason: "WhatsApp Business not configured", provider }
  }

  try {
    const send = Object.prototype.hasOwnProperty.call(WHATSAPP_SENDERS, provider) ? WHATSAPP_SENDERS[provider] : undefined
    if (!send) {
      return { status: "skipped", reason: `Unknown WHATSAPP_PROVIDER: ${provider}`, provider }
    }
    return await send(message, apiKey, resolved.env)
  } catch (error: any) {
    return { status: "failed", error: error?.message ?? "whatsapp send failed", provider }
  }
}

// --- Meta WhatsApp Cloud API ---------------------------------------------
async function sendViaMetaCloud(message: WhatsAppMessage, accessToken: string, env: EnvSnapshot): Promise<ChannelResult> {
  const provider = "meta_cloud"
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID
  if (!phoneNumberId) {
    return { status: "skipped", reason: "WHATSAPP_PHONE_NUMBER_ID not set", provider }
  }
  const version = process.env.WHATSAPP_API_VERSION ?? "v21.0"
  const template = env.WHATSAPP_TEMPLATE?.trim()

  const payload = template
    ? {
        messaging_product: "whatsapp",
        to: digits(message.to),
        type: "template",
        template: {
          name: template,
          language: { code: env.WHATSAPP_TEMPLATE_LANG?.trim() || "en" },
          components: [
            ...(env.WHATSAPP_TEMPLATE_HEADER?.trim().toLowerCase() === "image" && message.headerImageUrl
              ? [{ type: "header", parameters: [{ type: "image", image: { link: message.headerImageUrl } }] }]
              : []),
            // Template variables must be single-line. Keep the rendered layout in plain-text sends.
            { type: "body", parameters: [{ type: "text", text: message.body.replace(/\s+/gu, " ").trim() }] },
          ],
        },
      }
    : {
        messaging_product: "whatsapp",
        to: digits(message.to),
        type: "text",
        text: { preview_url: true, body: message.body },
      }

  const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    const body = await res.text().catch(() => "")
    return { status: "failed", error: `meta_cloud ${res.status}: ${body.slice(0, 200)}`, provider }
  }
  const data = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }> }
  return { status: "sent", ref: data.messages?.[0]?.id ?? null, provider }
}

// --- Twilio WhatsApp ------------------------------------------------------
async function sendViaTwilio(message: WhatsAppMessage, authToken: string, env: EnvSnapshot): Promise<ChannelResult> {
  const provider = "twilio"
  const sid = env.TWILIO_ACCOUNT_SID
  const from = env.WHATSAPP_FROM // e.g. +14155238886
  if (!sid || !from) {
    return { status: "skipped", reason: "TWILIO_ACCOUNT_SID / WHATSAPP_FROM not set", provider }
  }
  const form = new URLSearchParams({
    From: `whatsapp:${from}`,
    To: `whatsapp:+${digits(message.to)}`,
    Body: message.body,
  })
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

// --- 360dialog ------------------------------------------------------------
async function sendVia360dialog(message: WhatsAppMessage, apiKey: string, env: EnvSnapshot): Promise<ChannelResult> {
  const provider = "360dialog"
  const base = env.WHATSAPP_360_BASE_URL?.trim() || "https://waba-v2.360dialog.io"
  const res = await fetch(`${base}/messages`, {
    method: "POST",
    headers: { "D360-API-KEY": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: digits(message.to),
      type: "text",
      text: { preview_url: true, body: message.body },
    }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    return { status: "failed", error: `360dialog ${res.status}: ${body.slice(0, 200)}`, provider }
  }
  const data = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }> }
  return { status: "sent", ref: data.messages?.[0]?.id ?? null, provider }
}
