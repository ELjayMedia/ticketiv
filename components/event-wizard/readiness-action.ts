const WIZARD_STEPS = new Set(["basics", "lineup", "schedule", "venue", "sponsors", "tickets", "policies", "publish"])

type ReadinessAction = {
  href: string
  label: string
}

export function getReadinessAction(item: { key: string; step?: string }, orgId: string, eventId: string): ReadinessAction | null {
  if (item.step && WIZARD_STEPS.has(item.step)) {
    const labels: Record<string, string> = {
      image: "Upload image",
      payment_method: "Configure",
      policy: "Add policy",
      title: "Edit basics",
      category: "Choose category",
      lineup: "Add lineup",
      date: "Set dates",
      venue: "Choose venue",
      tickets: "Add tickets",
      online_channel: "Enable online sales",
      live_stats: "Review tickets",
    }
    return { href: `?step=${item.step}`, label: labels[item.key] ?? "Fix in wizard" }
  }

  if (item.step === "finance") {
    return { href: `/orgs/${orgId}/payouts/accounts`, label: "Connect payout account" }
  }

  if (item.step === "staff") {
    return { href: `/orgs/${orgId}/events/${eventId}/staff`, label: "Manage check-in staff" }
  }

  return null
}
