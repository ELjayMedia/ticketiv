import { createServerSupabaseClient } from "@/lib/supabase-server"
import { RESALE_OFFERED } from "@/lib/resale-availability"

export type NotificationActionKind =
  | "ticket"
  | "transfer"
  | "waitlist"
  | "resale"
  | "refund"
  | "event"
  | "generic"

export interface AttendeeNotification {
  id: string
  type: string
  status: string | null
  channel: string | null
  title: string
  message: string
  createdAt: string
  readAt: string | null
  isUnread: boolean
  actionHref: string
  actionLabel: string
  actionKind: NotificationActionKind
}

type RawNotificationPayload = Record<string, unknown> | null

type RawNotificationRow = {
  id: string
  type: string | null
  payload: RawNotificationPayload
  status: string | null
  channel: string | null
  created_at: string | null
  sent_at: string | null
  delivered_at: string | null
  read_at: string | null
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null
}

function titleCaseType(type: string): string {
  return type
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (m) => m.toUpperCase())
}

function formatPaymentAmount(payload: Record<string, unknown>): string | null {
  const currency = asText(payload.currency)?.toUpperCase()
  const rawAmount = payload.amount ?? payload.total ?? payload.total_amount
  const amount = typeof rawAmount === "number"
    ? rawAmount
    : typeof rawAmount === "string" && rawAmount.trim() !== ""
      ? Number(rawAmount)
      : Number.NaN

  if (!currency || !Number.isFinite(amount)) return null

  try {
    return new Intl.NumberFormat("en-SZ", {
      style: "currency",
      currency,
      currencyDisplay: "code",
    }).format(amount)
  } catch {
    return `${currency} ${amount.toFixed(2)}`
  }
}

function baseFields(row: RawNotificationRow) {
  return {
    readAt: row.read_at,
    isUnread: row.read_at == null,
  }
}

function mapNotification(row: RawNotificationRow): AttendeeNotification {
  const type = row.type ?? "generic"
  const payload = row.payload ?? {}
  const eventTitle = asText(payload.eventTitle) ?? asText(payload.event_title)
  const eventSlug = asText(payload.eventSlug) ?? asText(payload.event_slug)
  const explicitTitle = asText(payload.title)
  const explicitMessage = asText(payload.message) ?? asText(payload.body)
  const explicitHref = asText(payload.href)
  const base = baseFields(row)

  // Event Companion, release 3: "How was it?" and new events from followed organisers and artists.
  if (type === "feedback_request" || type === "organizer_new_event" || type === "artist_new_event" || type === "venue_new_event" || type === "series_new_event") {
    const ask = type === "feedback_request"
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? (ask ? (eventTitle ? `How was ${eventTitle}?` : "How was it?") : eventTitle ? `New event: ${eventTitle}` : "New event"),
      message: explicitMessage || (ask ? "Rate it in a tap. Only the organiser sees your rating." : type === "artist_new_event" ? "An artist you follow has a new event." : type === "venue_new_event" ? "A venue you follow has a new event." : type === "series_new_event" ? "A series you follow has a new date." : "An organiser you follow announced a new event."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? (eventSlug ? `/events/${eventSlug}` : "/tickets"),
      actionLabel: ask ? "Rate the event" : "View event",
      actionKind: "event",
    }
  }

  // Event Companion reminders: ticket holders (24h / 2h) and saved events.
  if (type === "event_reminder" || type === "saved_event_reminder") {
    const saved = type === "saved_event_reminder"
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? (eventTitle ? `${saved ? "Coming up" : "Reminder"}: ${eventTitle}` : "Event reminder"),
      message: explicitMessage || (saved ? "An event you saved is coming up." : "Your event is coming up."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? (saved && eventSlug ? `/events/${eventSlug}` : "/tickets"),
      actionLabel: saved ? "View event" : "Open event guide",
      actionKind: "event",
    }
  }

  // Official notice from an event's organiser (Event Companion).
  if (type === "event_update") {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? (eventTitle ? `Update for ${eventTitle}` : "Event update"),
      message: explicitMessage || (eventTitle ? `${eventTitle} has a new update from the organiser.` : "The organiser posted an update."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/tickets",
      actionLabel: "Open event guide",
      actionKind: "event",
    }
  }

  if (type.includes("transfer")) {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? "Ticket transfer update",
      message: explicitMessage ?? (eventTitle ? `There is a transfer update for ${eventTitle}.` : "You have a ticket transfer update."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/tickets?tab=transfers",
      actionLabel: "View transfers",
      actionKind: "transfer",
    }
  }

  if (type.includes("waitlist")) {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? "Waitlist update",
      message: explicitMessage ?? (eventTitle ? `There is a waitlist update for ${eventTitle}.` : "Your waitlist status has changed."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/waitlist",
      actionLabel: "View waitlist",
      actionKind: "waitlist",
    }
  }

  if (type.includes("resale") || type.includes("listing")) {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? "Ticket listing update",
      message: explicitMessage ?? (eventTitle ? `There is a listing update for ${eventTitle}.` : "Your ticket listing has an update."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      // Resale isn't offered for now (lib/resale-availability.ts); its pages
      // 404, so an old listing notice points at the fan's tickets instead.
      actionHref: RESALE_OFFERED ? (explicitHref ?? "/resale") : "/tickets",
      actionLabel: RESALE_OFFERED ? "View listings" : "View tickets",
      actionKind: "resale",
    }
  }

  if (type.includes("refund")) {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? "Refund update",
      message: explicitMessage ?? (eventTitle ? `There is a refund update for ${eventTitle}.` : "Your refund status has changed."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/orders",
      actionLabel: "View orders",
      actionKind: "refund",
    }
  }

  if (type.includes("event")) {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? "Event update",
      message: explicitMessage ?? (eventTitle ? `${eventTitle} has an update.` : "An event you follow has an update."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? (eventSlug ? `/events/${encodeURIComponent(eventSlug)}` : "/"),
      actionLabel: eventSlug ? "View event" : "Discover events",
      actionKind: "event",
    }
  }

  if (type === "payment_succeeded" || type === "payment_success" || type === "payment_completed") {
    const amount = formatPaymentAmount(payload)
    const orderId = asText(payload.orderId) ?? asText(payload.order_id)

    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? "Payment received",
      message: explicitMessage ?? (amount
        ? `Your payment of ${amount} was successful. Your tickets are ready.`
        : "Your payment was successful. Your tickets are ready."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? (orderId ? `/orders/${encodeURIComponent(orderId)}` : "/tickets"),
      actionLabel: orderId ? "View order" : "View tickets",
      actionKind: "ticket",
    }
  }

  if (type.includes("ticket") || type.includes("order")) {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? "Ticket update",
      message: explicitMessage ?? (eventTitle ? `Your ticket for ${eventTitle} has an update.` : "Your ticket has an update."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/tickets",
      actionLabel: "View tickets",
      actionKind: "ticket",
    }
  }

  // Duplicate-event guard: a request to the original organiser, and the answer to the requester.
  if (type === "duplicate_permission_request" || type === "duplicate_permission_decision") {
    const incoming = type === "duplicate_permission_request"
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? (incoming ? "An organiser is asking to list an event like yours" : "Your request was answered"),
      message: explicitMessage || (incoming ? "Read their message and approve or decline." : "Open the event to see the answer."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/organizer",
      actionLabel: incoming ? "Review request" : "Open event",
      actionKind: "generic",
    }
  }

  // Artist bookings (TICK-461) and announcements to followers (TICK-486).
  if (type === "artist_booking_request" || type === "artist_booking_message" || type === "artist_booking_decision" || type === "artist_announcement") {
    const announcement = type === "artist_announcement"
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title:
        explicitTitle ??
        (announcement ? "News from an artist you follow" : type === "artist_booking_request" ? "New booking request" : type === "artist_booking_message" ? "New message about a booking" : "Your booking request was answered"),
      message: explicitMessage || (announcement ? "Open to read it." : "Open the booking to read it."),
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/me",
      actionLabel: announcement ? "View" : "Open booking",
      actionKind: announcement ? "event" : "generic",
    }
  }

  // Venue marketplace (TICK-460): enquiries, replies and decisions.
  if (type === "venue_enquiry" || type === "venue_enquiry_message" || type === "venue_enquiry_decision") {
    return {
      id: row.id,
      type,
      status: row.status,
      channel: row.channel,
      title: explicitTitle ?? (type === "venue_enquiry" ? "New venue enquiry" : type === "venue_enquiry_message" ? "New message on a venue enquiry" : "Your venue enquiry was answered"),
      message: explicitMessage || "Open the enquiry to read it.",
      createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
      ...base,
      actionHref: explicitHref ?? "/me",
      actionLabel: "Open enquiry",
      actionKind: "generic",
    }
  }

  return {
    id: row.id,
    type,
    status: row.status,
    channel: row.channel,
    title: explicitTitle ?? titleCaseType(type),
    message: explicitMessage ?? "You have a Ticketiv update.",
    createdAt: row.created_at ?? row.sent_at ?? new Date().toISOString(),
    ...base,
    actionHref: explicitHref ?? "/me",
    actionLabel: "View account",
    actionKind: "generic",
  }
}

export async function getMyNotifications(): Promise<AttendeeNotification[]> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return []

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return []

  const { data, error } = await supabase
    .from("notifications")
    .select("id,type,payload,status,channel,created_at,sent_at,delivered_at,read_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(50)

  if (error) {
    console.error("[notifications] list:", error)
    return []
  }

  return ((data ?? []) as RawNotificationRow[]).map(mapNotification)
}

export async function getMyMutedNotificationTypes(): Promise<string[]> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return []
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.rpc as any)('fn_get_my_notification_mutes')
  return (data as string[]) ?? []
}

export async function getUnreadNotificationCount(): Promise<number> {
  const supabase = createServerSupabaseClient()
  if (!supabase) return 0

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return 0

  const { count, error } = await supabase
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id)
    .is("read_at", null)

  if (error) {
    console.error("[notifications] unread count:", error)
    return 0
  }

  return count ?? 0
}
