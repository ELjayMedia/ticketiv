import { QUEUES, type AdminRoleTier, type QueueKey } from "@/lib/super-admin/console"

export type QueueTeam = (typeof QUEUES)[number]["team"]
export type QueueView = QueueKey | "all" | "mine" | "team"

const ROLE_TEAM: Partial<Record<AdminRoleTier, QueueTeam>> = {
  support_admin: "Support",
  finance_admin: "Money",
  event_ops_admin: "Events",
}

export function getHomeQueue(role: AdminRoleTier, query: unknown): { active: QueueView; team?: QueueTeam } {
  const team = ROLE_TEAM[role]
  if (query === "all" || query === "mine") return { active: query, team }
  const explicit = QUEUES.find(({ key }) => key === query)
  if (explicit) return { active: explicit.key, team }
  return { active: team ? "team" : "all", team }
}

export function queueMatchesTeam(queue: QueueKey, team?: QueueTeam): boolean {
  return Boolean(team && QUEUES.some((entry) => entry.key === queue && entry.team === team))
}
