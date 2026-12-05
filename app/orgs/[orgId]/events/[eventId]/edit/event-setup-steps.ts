export const EVENT_SETUP_STEPS = [
  { key: "basics", label: "Basics", stage: "details" },
  { key: "schedule", label: "Dates", stage: "details" },
  { key: "venue", label: "Venue", stage: "details" },
  { key: "lineup", label: "Lineup", stage: "details" },
  { key: "sponsors", label: "Sponsors", stage: "details" },
  { key: "tickets", label: "Ticket types", stage: "tickets" },
  { key: "policies", label: "Payments & policies", stage: "tickets" },
  { key: "publish", label: "Publish", stage: "review" },
] as const

export const EVENT_SETUP_STAGES = [
  { key: "details", label: "Details", entry: "basics" },
  { key: "tickets", label: "Tickets", entry: "tickets" },
  { key: "review", label: "Review & publish", entry: "publish" },
] as const

export type EventSetupStep = (typeof EVENT_SETUP_STEPS)[number]["key"]

export function getEventSetupStep(requestedStep: string | null | undefined) {
  return EVENT_SETUP_STEPS.find((step) => step.key === requestedStep) ?? EVENT_SETUP_STEPS[0]
}
