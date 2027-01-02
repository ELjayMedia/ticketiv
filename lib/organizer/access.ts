import "server-only"

import { cache } from "react"
import { redirect } from "next/navigation"

import { getAuthUser } from "@/lib/auth/session"
import {
  canChangeSettings,
  canManageTeam,
  canOpenSection,
  canViewFinance,
  organizerHomeSection,
  organizerRoleFrom,
  strongestOrganizerRole,
  type OrganizerRole,
  type OrganizerSection,
} from "@ticketiv/shared"
import { createAdminClient } from "@/lib/supabase/admin"
import { canSupportOrders } from "@/lib/organizer/order-support-roles"
import { canWorkEventWith, resolveOrganizerAccess } from "@/lib/organizer/resolve"
import { createServerSupabaseClient } from "@/lib/supabase-server"
import { canPlatformAdminMutate } from "@/lib/super-admin/permissions"

/**
 * Who the signed-in person is inside one organisation's workspace (ADR 0002).
 *
 * Role = the broadest of their org membership and their per-event
 * assignments (event_staff). Platform admins are managers everywhere.
 * Door staff and scanners assigned per event only see those events.
 *
 * Cached per request so the layout and the page share one lookup.
 */
export interface OrganizerAccess {
  userId: string
  /** org_members.role, or null when access comes only from event assignments. */
  storedRole: string | null
  role: OrganizerRole
  isPlatformAdmin: boolean
  /** False for read-only platform admins, who may inspect but never mutate. */
  canPlatformMutate: boolean
  /**
   * Events this person may work. null means every event in the org
   * (an org-level member); otherwise only these assigned event ids.
   */
  eventIds: string[] | null
  /** Events this person manages through an event-level manager assignment (event-only access). */
  managedEventIds: string[]
}

export const getOrganizerAccess = cache(async (orgId: string): Promise<OrganizerAccess | null> => {
  const supabase = createServerSupabaseClient()
  if (!supabase) return null
  const user = await getAuthUser()
  if (!user) return null

  const [membershipRes, assignmentsRes, adminRes] = await Promise.all([
    supabase.from("org_members").select("role").eq("user_id", user.id).eq("org_id", orgId).maybeSingle(),
    // event_staff is hidden from authenticated reads (RLS denies all), so the
    // caller's own assignments are read server-side after authenticating them,
    // as the event workspace layout does. Never reaches the browser.
    createAdminClient()
      .from("event_staff")
      .select("event_id, role, events!inner(org_id)")
      .eq("user_id", user.id)
      .eq("active", true)
      .eq("events.org_id", orgId),
    supabase.from("admin_users").select("user_id, role_tier").eq("user_id", user.id).eq("active", true).maybeSingle(),
  ])

  // A failed query is not "no access". Treating it as one sent organisers to
  // /403 when UAT's database lost its profiles column grants; surface it.
  for (const [name, res] of [["org_members", membershipRes], ["event_staff", assignmentsRes], ["admin_users", adminRes]] as const) {
    if (res.error) throw new Error(`Could not load organiser access (${name}): ${res.error.code ?? ""} ${res.error.message}`.trim())
  }

  const resolved = resolveOrganizerAccess({
    storedRole: membershipRes.data?.role ? String(membershipRes.data.role) : null,
    assignments: (assignmentsRes.data ?? []) as Array<{ event_id: string; role: string | null }>,
    isPlatformAdmin: Boolean(adminRes.data),
  })
  return resolved
    ? {
        userId: user.id,
        ...resolved,
        canPlatformMutate: canPlatformAdminMutate(adminRes.data?.role_tier),
      }
    : null
})

/** Path where a role starts in an organisation's workspace. */
export function organizerHomePath(orgId: string, role: OrganizerRole): string {
  switch (organizerHomeSection(role)) {
    case "dashboard":
      return `/orgs/${orgId}/dashboard`
    case "events":
      return `/orgs/${orgId}/events`
    default:
      return "/scan"
  }
}

export function canWorkEvent(access: OrganizerAccess, eventId: string): boolean {
  return canWorkEventWith(access, eventId)
}

interface RequireOptions {
  /** Event-scoped page: the person must be allowed to work this event. */
  eventId?: string
  /** Extra rule for team pages (owner/admin) or settings pages (owner). */
  team?: boolean
  settings?: boolean
}

/**
 * Gate a workspace page by section. Sends people who can't open it to the
 * place their role starts, so a scanner who follows a dashboard link lands on
 * the scanner rather than an error.
 */
export async function requireOrganizerSection(
  orgId: string,
  section: OrganizerSection,
  options: RequireOptions = {},
): Promise<OrganizerAccess> {
  const access = await getOrganizerAccess(orgId)
  if (!access) redirect("/login")

  const allowed =
    canOpenSection(access.role, section) &&
    (!options.eventId || canWorkEvent(access, options.eventId)) &&
    (!options.team || access.isPlatformAdmin || canManageTeam(access.storedRole)) &&
    (!options.settings || access.isPlatformAdmin || canChangeSettings(access.storedRole)) &&
    // Money pages: owners and finance only, as in the payouts permission (TICK-277).
    ((section !== "finance" && section !== "payouts") || access.isPlatformAdmin || canViewFinance(access.storedRole))

  if (!allowed) redirect(organizerHomePath(orgId, access.role))
  return access
}

export function canManageEventIn(access: OrganizerAccess, eventId: string): boolean {
  return (
    (access.isPlatformAdmin && access.canPlatformMutate) ||
    organizerRoleFrom(access.storedRole) === "manager" ||
    access.managedEventIds.includes(eventId)
  )
}

/** Event management (overview, edit, tickets, orders, staff, operations) is for managers only. */
export async function requireEventManager(orgId: string, eventId: string): Promise<OrganizerAccess> {
  const access = await requireOrganizerSection(orgId, "events", { eventId })
  if (!canManageEventIn(access, eventId)) redirect(`/orgs/${orgId}/events/${eventId}/door`)
  return access
}

/**
 * An event's order page (TICK-577): event managers, plus the organisation
 * members the refund actions allow (the finance role), so finance can open the
 * order they are refunding. Everyone else is handled as requireEventManager.
 */
export async function requireOrderSupport(orgId: string, eventId: string): Promise<OrganizerAccess> {
  const access = await getOrganizerAccess(orgId)
  if (access && canSupportOrders(access.storedRole) && canWorkEvent(access, eventId)) return access
  return requireEventManager(orgId, eventId)
}

/** Creating events is org-wide management, not something an event assignment grants. */
export async function requireOrgManager(orgId: string): Promise<OrganizerAccess> {
  const access = await requireOrganizerSection(orgId, "events")
  const canManage =
    (access.isPlatformAdmin && access.canPlatformMutate) ||
    organizerRoleFrom(access.storedRole) === "manager"
  if (!canManage) redirect(organizerHomePath(orgId, access.role))
  return access
}

/** Workspace settings and deletion: org owners or mutable platform admins only. */
export async function requireOrgOwner(orgId: string): Promise<OrganizerAccess> {
  const access = await requireOrganizerSection(orgId, "settings", { settings: true })
  const canOwn =
    (access.isPlatformAdmin && access.canPlatformMutate) || canChangeSettings(access.storedRole)
  if (!canOwn) redirect(organizerHomePath(orgId, access.role))
  return access
}
