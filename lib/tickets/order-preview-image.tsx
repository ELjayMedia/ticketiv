import "server-only"
import { ImageResponse } from "next/og"
import { DEFAULT_EVENT_TIME_ZONE } from "@ticketiv/shared"

import { MyTicketsViewSchema } from "@/lib/schemas/views"
import { createAdminClient } from "@/lib/supabase/admin"
import { verifyOrderToken } from "@/lib/ticket-tokens"

// Order link preview card (/o/{token}): what WhatsApp, iMessage and email
// clients show when the link is shared (app/(focused)/o/[token]/opengraph-image),
// and the image header of the WhatsApp ticket template
// (app/api/orders/preview/[token]/route.ts — a stable URL, because Next adds a
// hash to metadata image paths inside route groups). Option A "Stub": a violet
// event half and a white stub. It carries the event, date, venue and ticket
// count only. Never the QR or ticket codes: the preview can be cached by the
// chat app, and entry must stay behind the live, status-aware ticket page.

export const ORDER_PREVIEW_SIZE = { width: 1200, height: 630 }

const ACCENT = "#6b3fbd"
const INK = "#0a0a0c"
const INK_3 = "#6e6c70"
const LINE_2 = "#d8d6d3"
const SURFACE_2 = "#f3f1ee"

export async function renderOrderPreviewImage(token: string): Promise<ImageResponse> {
  const details = await loadDetails(token)

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: SURFACE_2, padding: 56 }}>
        <div style={{ display: "flex", flex: 1, borderRadius: 32, overflow: "hidden", background: "#fff" }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              flex: 1,
              background: ACCENT,
              color: "#fff",
              padding: "48px 56px",
              gap: 18,
            }}
          >
            <div style={{ fontSize: 24, letterSpacing: 3, textTransform: "uppercase", opacity: 0.85 }}>
              {details ? `${details.count} ${details.count === 1 ? "ticket" : "tickets"}` : "Your tickets"}
            </div>
            <div style={{ fontSize: 76, fontWeight: 900, lineHeight: 0.95, textTransform: "uppercase" }}>
              {details?.title ?? "Ticketiv"}
            </div>
            {details?.when && <div style={{ fontSize: 32, fontWeight: 600 }}>{details.when}</div>}
            {details?.venue && <div style={{ fontSize: 28, opacity: 0.9 }}>{details.venue}</div>}
          </div>

          {/* Tear line */}
          <div style={{ display: "flex", width: 0, borderLeft: `4px dashed ${LINE_2}`, margin: "24px 0" }} />

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              width: 300,
              gap: 16,
              color: INK,
            }}
          >
            <div style={{ fontSize: 40, fontWeight: 800 }}>ticketiv</div>
            <div style={{ fontSize: 24, color: INK_3, textAlign: "center", padding: "0 28px" }}>
              Tap to open your tickets
            </div>
          </div>
        </div>
      </div>
    ),
    ORDER_PREVIEW_SIZE,
  )
}

async function loadDetails(token: string) {
  const verification = verifyOrderToken(token)
  if (!verification.ok) return null
  try {
    const admin = createAdminClient()
    const { data } = await admin
      .from("v_my_tickets")
      .select("*")
      .eq("order_id", verification.orderId)
    const rows = (data ?? []).flatMap((raw) => {
      const parsed = MyTicketsViewSchema.safeParse(raw)
      return parsed.success ? [parsed.data] : []
    })
    if (rows.length === 0) return null
    const first = rows[0]
    const startIso = first.admission_starts_at ?? first.event_starts_at
    const start = startIso ? new Date(startIso) : null
    return {
      title: first.event_title,
      count: rows.length,
      when: start
        ? start.toLocaleString("en-SZ", { timeZone: DEFAULT_EVENT_TIME_ZONE, dateStyle: "medium", timeStyle: "short" })
        : "",
      venue: first.venue_name ?? "",
    }
  } catch {
    return null
  }
}
