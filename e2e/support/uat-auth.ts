import { randomBytes } from "node:crypto"
import { isIsolatedUatTarget } from "../../lib/testing/uat-target"

import type { Page } from "@playwright/test"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"

export const UAT_ORGS = {
  alpha: "da7a0000-0000-4000-8000-000000000001",
  beta: "da7a0000-0000-4000-8000-000000000002",
} as const

export const UAT_PERSONAS = {
  owner: {
    id: "da7a0001-0000-4000-8000-000000000001",
    email: "uat-owner@uat.ticketiv.invalid",
  },
  admin: {
    id: "da7a0001-0000-4000-8000-000000000002",
    email: "uat-admin@uat.ticketiv.invalid",
  },
  finance: {
    id: "da7a0001-0000-4000-8000-000000000003",
    email: "uat-finance@uat.ticketiv.invalid",
  },
  scanner: {
    id: "da7a0001-0000-4000-8000-000000000004",
    email: "uat-scanner@uat.ticketiv.invalid",
  },
  cashier: {
    id: "da7a0001-0000-4000-8000-000000000005",
    email: "uat-cashier@uat.ticketiv.invalid",
  },
  betaOwner: {
    id: "da7a0001-0000-4000-8000-000000000008",
    email: "uat-beta-owner@uat.ticketiv.invalid",
  },
} as const

export type UatPersona = (typeof UAT_PERSONAS)[keyof typeof UAT_PERSONAS]

export interface ProvisionedUatLogin {
  id: string
  email: string
  password: string
}

const provisionedUserIds = new Set<string>()

const REQUIRED_ENV = [
  "PLAYWRIGHT_BASE_URL",
  "TEST_SUPABASE_URL",
  "TEST_SUPABASE_SERVICE_ROLE_KEY",
] as const

export interface AuthenticatedUatConfig {
  ready: boolean
  missing: string[]
  sharedEnvironmentAcknowledged: boolean
  projectRefMatches: boolean
  baseUrl: string | null
  supabaseUrl: string | null
  serviceKey: string | null
  allowedProjectRef: string | null
}

export function readAuthenticatedUatConfig(): AuthenticatedUatConfig {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]?.trim())
  const baseUrl = process.env.PLAYWRIGHT_BASE_URL?.trim() || null
  const supabaseUrl = process.env.TEST_SUPABASE_URL?.trim() || null
  const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY?.trim() || null
  const allowedProjectRef = process.env.TEST_SUPABASE_ALLOW_PROJECT_REF?.trim() || null
  const sharedEnvironmentAcknowledged = process.env.E2E_ALLOW_ISOLATED_UAT === "1"
  const projectRefMatches = isIsolatedUatTarget(supabaseUrl)

  return {
    ready:
      process.env.E2E_STRICT === "1" &&
      missing.length === 0 &&
      sharedEnvironmentAcknowledged &&
      projectRefMatches,
    missing,
    sharedEnvironmentAcknowledged,
    projectRefMatches,
    baseUrl,
    supabaseUrl,
    serviceKey,
    allowedProjectRef,
  }
}

export function createUatAdmin(config: AuthenticatedUatConfig): SupabaseClient {
  if (!config.ready || !config.supabaseUrl || !config.serviceKey) {
    throw new Error("Authenticated UAT is not safely configured.")
  }

  return createClient(config.supabaseUrl, config.serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
}

export function isUatSeedAcknowledgement(value: unknown): boolean {
  if (!value || typeof value !== "object") return false

  const result = value as { ok?: unknown; currency?: unknown; seeded?: unknown }
  return (result.ok === true && result.currency === "ZAR") || result.seeded === true
}

export async function seedUatFixtures(admin: SupabaseClient) {
  const { data, error } = await admin.rpc("fn_seed_uat_fixtures")
  if (error) throw new Error(`fn_seed_uat_fixtures failed: ${error.message}`)

  // Production was compacted from the richer { ok, currency, ... } contract to
  // { seeded: true }. Accept both migration generations, then prove the money
  // invariant from the row the browser tests actually consume.
  if (!isUatSeedAcknowledgement(data)) {
    throw new Error("UAT seed returned an unexpected fixture contract.")
  }

  const { data: ticketType, error: ticketTypeError } = await admin
    .from("ticket_types")
    .select("currency")
    .eq("id", "da7a0004-0000-4000-8000-000000000001")
    .single()
  if (ticketTypeError || ticketType?.currency !== "ZAR") {
    throw new Error(`UAT seed did not create the ZAR ticket fixture: ${ticketTypeError?.message ?? "wrong currency"}`)
  }

  // The main seed starts by tearing down ORG_A, which also removes the public
  // discovery event. Restore it after every per-spec reseed so Playwright file
  // ordering cannot silently destroy the attendee journey fixture.
  const { data: discovery, error: discoveryError } = await admin.rpc("fn_seed_public_discovery_event")
  if (discoveryError) {
    throw new Error(`fn_seed_public_discovery_event failed: ${discoveryError.message}`)
  }
  if (!(discovery && typeof discovery === "object" && (discovery as { seeded?: unknown }).seeded === true)) {
    throw new Error("Public discovery seed returned an unexpected fixture contract.")
  }
}

export async function teardownUatFixtures(admin: SupabaseClient) {
  const { error } = await admin.rpc("fn_teardown_uat_fixtures")
  if (error) throw new Error(`fn_teardown_uat_fixtures failed: ${error.message}`)

  for (const userId of provisionedUserIds) {
    await admin.from("notifications").delete().eq("user_id", userId)
    await admin.from("profiles").delete().eq("user_id", userId)
    const { error: deleteError } = await admin.auth.admin.deleteUser(userId)
    if (deleteError) throw new Error(`Unable to remove provisioned UAT user: ${deleteError.message}`)
    provisionedUserIds.delete(userId)
  }

  // Per-spec cleanup must not remove the workflow-scoped discovery fixture.
  // The workflow's final seed:uat:teardown call removes both fixture sets.
  const { error: discoveryError } = await admin.rpc("fn_seed_public_discovery_event")
  if (discoveryError) {
    throw new Error(`Unable to preserve the public discovery fixture after UAT teardown: ${discoveryError.message}`)
  }
}

export async function provisionUatLogin(
  admin: SupabaseClient,
  persona: UatPersona,
): Promise<ProvisionedUatLogin> {
  // A fresh high-entropy password exists only in this worker's memory. The
  // fixture is torn down after the suite, so no reusable credential is stored
  // in source, CI variables or the shared database beyond the test lifetime.
  const password = `Tiv-${randomBytes(24).toString("base64url")}!9a`
  const localPart = persona.email.slice(0, persona.email.indexOf("@"))
  const email = `${localPart}-${randomBytes(8).toString("hex")}@uat.ticketiv.invalid`
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { source: "shared-uat" },
  })

  if (error) throw new Error(`Unable to create a run-owned UAT login for ${persona.email}: ${error.message}`)
  if (!data.user?.id || data.user.email?.toLowerCase() !== email) {
    throw new Error(`Supabase returned the wrong run-owned UAT user for ${persona.email}.`)
  }

  const { data: memberships, error: membershipReadError } = await admin
    .from("org_members")
    .select("org_id,role")
    .eq("user_id", persona.id)
  if (membershipReadError) {
    await admin.auth.admin.deleteUser(data.user.id)
    throw new Error(`Unable to read the ${persona.email} role fixture: ${membershipReadError.message}`)
  }
  if (!memberships?.length) {
    await admin.auth.admin.deleteUser(data.user.id)
    throw new Error(`The ${persona.email} role fixture has no organization membership.`)
  }

  const { error: membershipWriteError } = await admin.from("org_members").insert(
    memberships.map((membership) => ({
      org_id: membership.org_id,
      user_id: data.user!.id,
      role: membership.role,
    })),
  )
  if (membershipWriteError) {
    await admin.auth.admin.deleteUser(data.user.id)
    throw new Error(`Unable to clone the ${persona.email} role fixture: ${membershipWriteError.message}`)
  }

  provisionedUserIds.add(data.user.id)
  return { id: data.user.id, email, password }
}

/** Show the Ticketiv password form, which is folded away while ELJAY ID is on (EID-33). */
export async function openPasswordLogin(page: Page) {
  const existing = page.getByText("Log in with your existing Ticketiv account")
  await existing.or(page.getByLabel("Email or cellphone number *")).first().waitFor()
  if (await existing.isVisible()) await existing.click()
}

export async function signInUatPersona({
  page,
  email,
  password,
  baseUrl,
  nextPath,
}: {
  page: Page
  email: string
  password: string
  baseUrl: string
  nextPath: string
}) {
  const login = new URL("/login", baseUrl)
  login.searchParams.set("redirectTo", nextPath)

  await page.goto(login.toString(), { waitUntil: "domcontentloaded" })
  await openPasswordLogin(page)
  await page.getByLabel("Email or cellphone number *").fill(email)
  await page.getByLabel("Password *").fill(password)
  await page.getByRole("button", { name: /^Log in$/ }).click()
  await page.waitForURL(new URL(nextPath, baseUrl).toString(), { timeout: 30_000 })
}
