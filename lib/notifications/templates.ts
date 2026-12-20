import "server-only"

// Per-channel rendering for transactional templates. Each channel gets a shape
// it can actually send: email → subject/html/text, WhatsApp/SMS → a single
// body string. All channels link to the *live secure ticket page*, never an
// embedded QR image, so status stays accurate at the gate.

export type NotificationTemplate = "ticket_issued"

export interface TicketIssuedPayload {
  eventName: string
  eventDate: string // pre-formatted label, may be ""
  venueName?: string
  ticketType: string
  ticketCount: number
  totalLabel: string
  ticketUrl: string
  /** Public ticket-card image for a WhatsApp template header; never the QR. */
  previewImageUrl?: string
  receiptUrl: string
  claimUrl?: string
}

export interface EmailContent {
  subject: string
  html: string
  text: string
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)
}

// Option A "Stub" email: a violet event half and a white stub, built from
// tables so it holds up in Outlook / Gmail. The stub says where the QR is
// instead of showing it: the live ticket page is the only place it appears.
export function renderEmail(p: TicketIssuedPayload): EmailContent {
  const plural = p.ticketCount === 1 ? "" : "s"
  const subject = `Your ${p.eventName} ticket${plural}`
  const text = [
    `You're in. Here ${p.ticketCount === 1 ? "is your ticket" : `are your ${p.ticketCount} tickets`} for ${p.eventName}.`,
    "",
    `${p.ticketCount} × ${p.ticketType}`,
    p.eventDate ? `When: ${p.eventDate}` : "",
    p.venueName ? `Where: ${p.venueName}` : "",
    `Total: ${p.totalLabel}`,
    "",
    `Open your ticket${plural}: ${p.ticketUrl}`,
    `Receipt: ${p.receiptUrl}`,
    p.claimUrl ? `Save your tickets for later: ${p.claimUrl}` : "",
    "",
    "Show the QR code in your ticket at the gate. Don't forward this email: anyone with the link can open the tickets.",
  ]
    .filter(Boolean)
    .join("\n")

  const font = "'Inter Tight',-apple-system,'Segoe UI',Roboto,Arial,sans-serif"
  const mono = "'JetBrains Mono',ui-monospace,Menlo,Consolas,monospace"
  const row = (label: string, value: string) =>
    `<tr><td style="padding:6px 0;color:#6e6c70;font-size:14px;width:120px">${label}</td><td style="padding:6px 0;font-size:14px;color:#0a0a0c">${value}</td></tr>`

  const claimHtml = p.claimUrl
    ? `<p style="color:#6e6c70;font-size:12px;line-height:1.5;margin:12px 0 0">Want to recover these later or open them on another device? <a href="${p.claimUrl}" style="color:#6b3fbd;font-weight:600">Save your tickets to an email account</a>.</p>`
    : ""

  const html = `
  <div style="background:#f3f1ee;padding:24px 12px;font-family:${font};color:#0a0a0c">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;border-collapse:separate">
    <tr><td style="padding:32px 32px 0">
      <div style="font-weight:700;font-size:18px;letter-spacing:-0.01em">ticketiv</div>
      <h1 style="font-size:26px;line-height:1.2;margin:16px 0 6px">You're in. Here ${p.ticketCount === 1 ? "is your ticket" : `are your ${p.ticketCount} tickets`}.</h1>
      <p style="font-size:15px;line-height:1.5;color:#2a2a2e;margin:0 0 20px">Show the QR code at the door. It works offline once opened.</p>
    </td></tr>
    <tr><td style="padding:0 32px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border:1px solid #ececea;border-radius:12px;overflow:hidden">
        <tr>
          <td style="background:#6b3fbd;color:#ffffff;padding:18px 20px;vertical-align:middle;border-radius:12px 0 0 12px">
            <div style="font-family:${mono};font-size:11px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85">${escapeHtml(p.ticketType)}</div>
            <div style="font-size:26px;font-weight:900;line-height:1;text-transform:uppercase;margin:8px 0">${escapeHtml(p.eventName)}</div>
            ${p.eventDate ? `<div style="font-size:13px">${escapeHtml(p.eventDate)}</div>` : ""}
            ${p.venueName ? `<div style="font-size:13px;margin-top:2px">${escapeHtml(p.venueName)}</div>` : ""}
          </td>
          <td style="width:0;border-left:2px dashed #d8d6d3;padding:0"></td>
          <td style="width:132px;padding:14px;text-align:center;vertical-align:middle">
            <div style="font-family:${mono};font-size:22px;font-weight:600">${p.ticketCount}×</div>
            <div style="font-size:12px;color:#6e6c70;line-height:1.4;margin-top:4px">QR in your ticket${plural}</div>
          </td>
        </tr>
      </table>
    </td></tr>
    <tr><td style="padding:22px 32px 0">
      <a href="${p.ticketUrl}" style="display:inline-block;background:#6b3fbd;color:#ffffff;text-decoration:none;padding:13px 22px;border-radius:10px;font-weight:600;font-size:15px">Open your ticket${plural}</a>
    </td></tr>
    <tr><td style="padding:20px 32px 0">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #ececea;padding-top:10px">
        ${row("Tickets", `${p.ticketCount} × ${escapeHtml(p.ticketType)}`)}
        ${row("Paid", escapeHtml(p.totalLabel))}
        ${row("Receipt", `<a href="${p.receiptUrl}" style="color:#6b3fbd">View receipt</a>`)}
      </table>
    </td></tr>
    <tr><td style="padding:12px 32px 32px">
      <p style="color:#6e6c70;font-size:12px;line-height:1.5;margin:12px 0 0">Don't forward this email. Anyone with the link can open your tickets. Use Transfer in the app to give one to a friend.</p>
      ${claimHtml}
    </td></tr>
  </table>
  </div>`

  return { subject, html, text }
}

// WhatsApp-ready transactional message. Provider-neutral plain text — a live
// adapter maps this onto an approved template's body parameter. WhatsApp shows
// the /o link's preview image (app/(focused)/o/[token]/opengraph-image.tsx)
// above this text, which is the "stub" card in the chat.
export function renderWhatsApp(p: TicketIssuedPayload): string {
  return [
    `*${p.eventName.toUpperCase()}*`,
    `Your ${p.ticketCount === 1 ? "ticket is" : `${p.ticketCount} tickets are`} ready.`,
    "",
    p.eventDate ? `Date: ${p.eventDate}` : null,
    p.venueName ? `Venue: ${p.venueName}` : null,
    `Ticket: ${p.ticketType}${p.ticketCount > 1 ? ` ×${p.ticketCount}` : ""}`,
    "",
    `Open your ticket${p.ticketCount === 1 ? "" : "s"}: ${p.ticketUrl}`,
    p.claimUrl ? `Save your tickets: ${p.claimUrl}` : null,
    "The QR code is only shown inside the secure link. Show it at the gate.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n")
}

// SMS fallback — short, single secure link, basic-device safe.
export function renderSms(p: TicketIssuedPayload): string {
  const save = p.claimUrl ? ` Save later: ${p.claimUrl}` : ""
  return `Your Ticketiv ticket for ${p.eventName} is ready: ${p.ticketUrl}${save} Show the QR code at the gate.`
}
