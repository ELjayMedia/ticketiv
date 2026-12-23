import { type NextRequest, NextResponse } from "next/server"
import { licensedCapacityMessage } from "@/lib/events/licensed-capacity"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import {
  isPerOrderLimitWithinBuyerLimit,
  isValidOptionalPurchaseLimit,
  parseOptionalPurchaseLimit,
} from "@/lib/tickets/purchase-limits"
import { parsePaymentProviderList, ticketPaymentMethodsProblem } from "@/lib/payments/availability-core"

export async function POST(request: NextRequest) {
  try {
    const supabase = createServerSupabaseClient()
    if (!supabase) {
      return NextResponse.json({ error: "Database not configured" }, { status: 500 })
    }

    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json()
    const {
      event_id,
      name,
      description,
      price_cents,
      currency,
      quota,
      per_user_limit: rawPerUserLimit,
      sale_start_at,
      sale_end_at,
      is_reserved_seating,
      channels: rawChannels,
      payment_providers: rawPaymentProviders,
    } = body
    const paymentProviders = parsePaymentProviderList(rawPaymentProviders)
    if (!paymentProviders.ok) {
      return NextResponse.json({ error: paymentProviders.error }, { status: 400 })
    }
    const perUserLimit = parseOptionalPurchaseLimit(rawPerUserLimit)
    const channels = Array.isArray(rawChannels)
      ? rawChannels.map((channel: any) => ({
          ...channel,
          quota: Number(channel.quota),
          per_order_limit: parseOptionalPurchaseLimit(channel.per_order_limit),
        }))
      : []

    if (!isValidOptionalPurchaseLimit(perUserLimit)) {
      return NextResponse.json({ error: "Per-user limit must be a positive whole number or left blank" }, { status: 400 })
    }
    if (channels.some((channel: any) => !Number.isInteger(channel.quota) || channel.quota < 0)) {
      return NextResponse.json({ error: "Channel quotas must be whole numbers of zero or more" }, { status: 400 })
    }
    if (channels.some((channel: any) => !isValidOptionalPurchaseLimit(channel.per_order_limit))) {
      return NextResponse.json({ error: "Per-order limits must be positive whole numbers or left blank" }, { status: 400 })
    }
    if (channels.some((channel: any) => !isPerOrderLimitWithinBuyerLimit(perUserLimit, channel.per_order_limit))) {
      return NextResponse.json({ error: "Per-order limits cannot exceed the per-buyer limit" }, { status: 400 })
    }

    // Verify event ownership
    const { data: event } = await supabase.from("events").select("org_id, payment_providers").eq("id", event_id).single()

    if (!event) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 })
    }

    const { data: orgMember } = await supabase
      .from("org_members")
      .select("org_id")
      .eq("user_id", user.id)
      .eq("org_id", event.org_id)
      .single()

    if (!orgMember) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const methodsProblem = ticketPaymentMethodsProblem(
      paymentProviders.providers,
      Array.isArray(event.payment_providers) ? event.payment_providers.map(String) : [],
      typeof currency === "string" ? currency.toUpperCase() : null,
    )
    if (methodsProblem) {
      return NextResponse.json({ error: methodsProblem }, { status: 400 })
    }

    // Validate channel quotas
    const totalChannelQuota = channels.reduce((sum: number, ch: any) => sum + ch.quota, 0)
    if (totalChannelQuota > quota) {
      return NextResponse.json({ error: "Sum of channel quotas cannot exceed total quota" }, { status: 400 })
    }

    // Insert ticket type
    const { data: ticketType, error: ticketError } = await supabase
      .from("ticket_types")
      .insert({
        event_id,
        name,
        price_cents,
        currency,
        quota,
        per_user_limit: perUserLimit,
        is_reserved_seating: is_reserved_seating || false,
        payment_providers: paymentProviders.providers,
      })
      .select()
      .single()

    if (ticketError) {
      console.error("[v0] Failed to create ticket type:", ticketError)
      const capacityMessage = licensedCapacityMessage(ticketError)
      if (capacityMessage) return NextResponse.json({ error: capacityMessage }, { status: 409 })
      return NextResponse.json({ error: ticketError.message }, { status: 500 })
    }

    // Insert channel configs
    if (channels && channels.length > 0) {
      const channelInserts = channels.map((ch: any) => ({
        ticket_type_id: ticketType.id,
        channel: ch.channel,
        quota: ch.quota,
        per_order_limit: ch.per_order_limit,
      }))

      const { error: channelError } = await supabase.from("ticket_type_channels").insert(channelInserts)

      if (channelError) {
        console.error("[v0] Failed to create channels:", channelError)
        // Rollback: delete ticket type
        await supabase.from("ticket_types").delete().eq("id", ticketType.id)
        return NextResponse.json({ error: "Failed to configure channels" }, { status: 500 })
      }
    }

    return NextResponse.json({ success: true, id: ticketType.id })
  } catch (error: any) {
    console.error("[v0] Ticket type creation error:", error)
    return NextResponse.json({ error: error.message || "Internal server error" }, { status: 500 })
  }
}
