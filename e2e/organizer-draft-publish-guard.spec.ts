import { randomBytes, randomUUID } from "node:crypto"

import { expect, test } from "./support/fixtures"
import type { SupabaseClient } from "@supabase/supabase-js"

import {
  createUatAdmin,
  readAuthenticatedUatConfig,
  signInUatPersona,
} from "./support/uat-auth"

// Exercise the actual organizer publish and buyer routes, in a new workspace
// whose only member is the run-owned synthetic organizer. No checkout.
const config = readAuthenticatedUatConfig()
const runId = randomUUID()
const orgId = randomUUID()
const venueId = randomUUID()
const email = `tick410-publish-${runId}@uat.ticketiv.invalid`
const password = `Tiv-${randomBytes(24).toString("base64url")}!9a`
const orgSlug = `e2e-publish-${runId}`
const orgName = `E2E Publish ${runId}`
const DRAFT_TITLE = `E2E TICK-334 draft ${runId}`

let admin: SupabaseClient | null = null
let userId: string | null = null
let orgCreated = false
let draftEventId: string | null = null

function shouldRun(projectName: string) {
  return config.ready && projectName === "desktop-chromium"
}

async function cleanupSyntheticWorkspace(client: SupabaseClient) {
  const failures: string[] = []
  async function remove(label: string, operation: PromiseLike<{ error: { message: string } | null }>) {
    const { error } = await operation
    if (error) failures.push(`${label}: ${error.message}`)
  }

  if (orgCreated) {
    // Confirm the random workspace still belongs exclusively to this fixture
    // before detaching any audit references or removing its records.
    const workspace = await client.from("organizations").select("id")
      .eq("id", orgId).eq("slug", orgSlug).eq("name", orgName).maybeSingle()
    if (workspace.error || !workspace.data) {
      throw new Error("Unable to confirm organizer UAT workspace ownership for cleanup")
    }
    const members = await client.from("org_members").select("user_id").eq("org_id", orgId)
    if (members.error || !members.data?.every(({ user_id }) => user_id === userId)) {
      throw new Error("Organizer UAT workspace contains an unexpected member; refusing cleanup")
    }

    let event = client.from("events").delete().eq("org_id", orgId).eq("title", DRAFT_TITLE)
    if (draftEventId) event = event.eq("id", draftEventId)
    await remove("event", event)
    await remove("venue", client.from("venues").delete().eq("org_id", orgId).eq("id", venueId))
    if (userId) {
      await remove("membership", client.from("org_members").delete().eq("org_id", orgId).eq("user_id", userId))
    }
    if (failures.length === 0) {
      // Publishing creates an audit row with a restrictive organization FK.
      // Preserve the audit record, as cleanup-uat-fixtures.sql does, and detach
      // only rows belonging to the verified synthetic workspace after deleting
      // its child fixtures, so their writes cannot reintroduce the FK.
      await remove("audit references", client.from("audit_log").update({ org_id: null }).eq("org_id", orgId))
    }
    if (failures.length === 0) {
      await remove("workspace", client.from("organizations").delete()
        .eq("id", orgId).eq("slug", orgSlug).eq("name", orgName).select("id").single())
    }
  }
  if (userId) {
    await remove("notices", client.from("notifications").delete().eq("user_id", userId))
    await remove("profile", client.from("profiles").delete().eq("user_id", userId))
    await remove("login", client.auth.admin.deleteUser(userId))
  }
  if (failures.length) throw new Error(`Unable to clean up organizer UAT fixture: ${failures.join("; ")}`)
}

test.describe("organizer draft creation and publish guard", () => {
  test.describe.configure({ mode: "serial" })
  test.beforeAll(async ({}, workerInfo) => {
    if (!shouldRun(workerInfo.project.name)) return

    admin = createUatAdmin(config)
    const login = await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { first_name: "E2E", last_name: "Organizer" },
    })
    if (login.error || !login.data.user?.id) throw new Error("Unable to create synthetic organizer login")
    if (login.data.user.email !== email) throw new Error("Unexpected synthetic organizer email")
    userId = login.data.user.id

    const org = await admin.from("organizations").insert({
      id: orgId, name: orgName, slug: orgSlug, default_currency: "ZAR",
    })
    expect(org.error, org.error?.message).toBeNull()
    orgCreated = true
    const member = await admin.from("org_members").insert({
      org_id: orgId, user_id: userId, role: "organizer_owner",
    })
    expect(member.error, member.error?.message).toBeNull()
    const venue = await admin.from("venues").insert({
      id: venueId, org_id: orgId, name: `E2E Venue ${runId}`, slug: `e2e-venue-${runId}`,
      city: "Mbabane", tz: "Africa/Mbabane",
    })
    expect(venue.error, venue.error?.message).toBeNull()
  })

  test.afterAll(async ({}, workerInfo) => {
    if (shouldRun(workerInfo.project.name) && admin) await cleanupSyntheticWorkspace(admin)
  })

  test("at phone width the organizer resumes and publishes a complete free event", async ({ page }, testInfo) => {
    test.setTimeout(150_000)
    test.skip(
      !shouldRun(testInfo.project.name),
      "Organizer UAT requires E2E_STRICT=1, E2E_ALLOW_ISOLATED_UAT=1 and allow-listed TEST_SUPABASE_* env; runs on desktop only.",
    )

    if (!userId || !admin || !config.baseUrl) {
      throw new Error("Organizer UAT setup did not initialize.")
    }

    const desktopViewport = page.viewportSize()
    if (!desktopViewport) throw new Error("Desktop viewport is not configured")
    const phoneViewport = { width: 390, height: 844 }
    await page.setViewportSize(phoneViewport)

    const newEventPath = `/orgs/${orgId}/events/new`
    await signInUatPersona({
      page,
      email,
      password,
      baseUrl: config.baseUrl,
      nextPath: newEventPath,
    })

    await expect(page.getByRole("heading", { name: "Create event" })).toBeVisible()
    await page.getByLabel("Event name").fill(DRAFT_TITLE)
    await page.getByRole("button", { name: /Continue to Details/i }).click()

    await page.waitForURL((url) =>
      url.pathname.startsWith(`/orgs/${orgId}/events/`) &&
      url.pathname.endsWith("/edit") &&
      url.searchParams.get("step") === "basics",
    )

    const match = new URL(page.url()).pathname.match(
      new RegExp(`^/orgs/${orgId}/events/([0-9a-f-]+)/edit$`, "i"),
    )
    expect(match, "draft creation should redirect to the event editor").not.toBeNull()
    draftEventId = match?.[1] ?? null
    if (!draftEventId) throw new Error("Unable to resolve the created draft event id.")

    const { data: created, error: createdError } = await admin
      .from("events")
      .select("id,org_id,title,status,visibility")
      .eq("id", draftEventId)
      .single()

    expect(createdError, createdError?.message).toBeNull()
    expect(created).toMatchObject({
      id: draftEventId,
      org_id: orgId,
      title: DRAFT_TITLE,
      status: "draft",
    })
    expect(created?.visibility).not.toBe("public")

    // The simplified route is real navigation, not a change to the publish gate.
    const setupNav = page.getByRole("navigation", { name: "Event setup steps" })
    await expect(setupNav.getByRole("button")).toHaveCount(3)
    await expect(setupNav.getByRole("button", { name: /Details/ })).toHaveAttribute("aria-current", "step")
    await expect(page.getByRole("region", { name: "Event dates" })).toBeVisible()
    await expect(page.getByRole("region", { name: "Event venue" })).toBeVisible()

    await page.getByRole("button", { name: "Continue to tickets" }).click()
    await expect(page).toHaveURL(/step=tickets$/)
    await expect(setupNav.getByRole("button", { name: /Tickets/ })).toHaveAttribute("aria-current", "step")
    await page.getByRole("button", { name: "Review & publish", exact: true }).click()
    await expect(page).toHaveURL(/step=publish$/)
    await expect(setupNav.getByRole("button", { name: /Review & publish/ })).toHaveAttribute("aria-current", "step")
    await expect(page.getByRole("heading", { name: "Publish event" })).toBeVisible()
    await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible()
    await expect(page.getByText(/required left$/i)).toBeVisible()
    await expect(page.getByRole("button", { name: "Publish event" })).toBeDisabled()

    // The UI guard is not the security boundary. Call the authenticated route
    // directly as the owner and prove the server independently rejects it.
    const publishResponse = await page.request.put(
      new URL(`/api/events/${draftEventId}/publish`, config.baseUrl).toString(),
      { data: { publish: true } },
    )
    expect(publishResponse.status()).toBe(400)

    const publishBody = (await publishResponse.json()) as {
      error?: string
      readiness?: {
        ready?: boolean
        checks?: Array<{ complete?: boolean; recommended?: boolean }>
      }
    }
    expect(publishBody.error).toBe("Complete the readiness checklist before publishing.")
    expect(publishBody.readiness?.ready).toBe(false)
    expect(
      publishBody.readiness?.checks?.some((check) => !check.recommended && !check.complete),
    ).toBe(true)

    const { data: after, error: afterError } = await admin
      .from("events")
      .select("status,visibility,published_at")
      .eq("id", draftEventId)
      .single()

    expect(afterError, afterError?.message).toBeNull()
    expect(after?.status).toBe("draft")
    expect(after?.visibility).not.toBe("public")
    expect(after?.published_at).toBeNull()

    // Resume the same private draft from its existing overview.
    const draftPath = `/orgs/${orgId}/events/${draftEventId}`
    await page.goto(draftPath)
    await page.getByRole("link", { name: "Continue setup", exact: true }).click()
    await expect(page).toHaveURL(`${config.baseUrl}${draftPath}/edit?step=basics`, { timeout: 20_000 })

    // The simpler three-stage navigation keeps advanced routes reachable.
    await page.goto(`${draftPath}/edit?step=sponsors`)
    await expect(setupNav.getByRole("button", { name: /Details/ })).toHaveAttribute("aria-current", "step")
    await expect(page.getByRole("navigation", { name: "Event detail sections" })
      .getByRole("button", { name: "Sponsors", exact: true })).toHaveAttribute("aria-current", "page")
    await page.goto(`${draftPath}/edit?step=policies`)
    await expect(setupNav.getByRole("button", { name: /Tickets/ })).toHaveAttribute("aria-current", "step")
    await expect(page.getByRole("navigation", { name: "Ticket setup sections" })
      .getByRole("button", { name: "Payments & policies", exact: true })).toHaveAttribute("aria-current", "page")

    // A single desktop Money entry still reaches the original Payouts page.
    await page.setViewportSize(desktopViewport)
    await page.goto(draftPath)
    const workspace = page.getByRole("navigation", { name: "Workspace", exact: true })
    const money = workspace.getByRole("link", { name: "Money", exact: true })
    await expect(money).toHaveCount(1)
    await expect(workspace.getByRole("link", { name: "Payouts", exact: true })).toHaveCount(0)
    await money.click()
    // Wait for the actual data views as well as the URL. The router can
    // commit the loading state before the server has returned the ledger.
    const expectView = expect.configure({ timeout: 20_000 })
    await expectView(page).toHaveURL(`${config.baseUrl}/orgs/${orgId}/finance`)
    await expectView(page.getByRole("heading", { name: "Finance summary", exact: true })).toBeVisible()
    await page.getByRole("link", { name: "Payouts", exact: true }).click()
    await expectView(page).toHaveURL(`${config.baseUrl}/orgs/${orgId}/payouts`)
    await expectView(page.getByRole("heading", { name: "Payouts & ledger", exact: true })).toBeVisible()
    await expect(money).toHaveAttribute("aria-current", "page")

    // Complete only this run's draft. The existing UAT workflow supplies
    // its sandbox publish prerequisite; this test never opens checkout.
    const day = 24 * 60 * 60 * 1000
    const now = Date.now()
    const dates = [14, 16].map((offset) => ({
      event_id: draftEventId,
      starts_at: new Date(now + offset * day).toISOString(),
      ends_at: new Date(now + offset * day + 2 * 60 * 60 * 1000).toISOString(),
    }))
    const slug = `uat-free-publish-${draftEventId}`
    const setup = await admin.from("events").update({
      slug,
      category: "music",
      venue_id: venueId,
      starts_at: dates[0].starts_at,
      ends_at: dates[1].ends_at,
      cover_image_url: `${config.baseUrl}/favicon.ico`,
      confirmation_message: "Synthetic UAT event. No payments.",
    }).eq("id", draftEventId).eq("org_id", orgId).select("id").single()
    expect(setup.error, setup.error?.message).toBeNull()
    const occurrenceResult = await admin.from("event_dates").insert(dates)
    expect(occurrenceResult.error, occurrenceResult.error?.message).toBeNull()

    const ticketId = randomUUID()
    const freeType = "UAT Free Admission"
    const ticketResult = await admin.from("ticket_types").insert({
      id: ticketId, event_id: draftEventId, name: freeType, price_cents: 0,
      currency: "ZAR", quota: 10, sales_status: "on_sale",
    })
    expect(ticketResult.error, ticketResult.error?.message).toBeNull()
    const channel = await admin.from("ticket_type_channels")
      .upsert({ ticket_type_id: ticketId, channel: "online" }, { onConflict: "ticket_type_id,channel" })
    expect(channel.error, channel.error?.message).toBeNull()

    await page.setViewportSize(phoneViewport)
    await page.goto(`${draftPath}/edit?step=publish`)
    const publishButton = page.getByRole("button", { name: "Publish event", exact: true })
    // The editor fetches the server's readiness checklist after navigation.
    await expect(publishButton).toBeEnabled({ timeout: 20_000 })
    // Keep this adjacent to the publishing write. An unexpected recipient
    // stops the test even if it appears to be another synthetic account.
    const members = await admin.from("org_members").select("user_id,role").eq("org_id", orgId)
    expect(members.error, members.error?.message).toBeNull()
    expect(members.data, "Only this run's organizer may receive publication notices")
      .toEqual([{ user_id: userId, role: "organizer_owner" }])
    const publishedResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/events/${draftEventId}/publish` &&
      response.request().method() === "PUT")
    await publishButton.click()
    const response = await publishedResponse
    expect(response.ok(), "The server must accept the completed checklist").toBe(true)
    expect((await response.json()).event).toMatchObject({ status: "published", visibility: "public" })

    const persistedDates = await admin.from("event_dates").select("starts_at").eq("event_id", draftEventId)
    expect(persistedDates.error, persistedDates.error?.message).toBeNull()
    expect(persistedDates.data?.map(({ starts_at }) => new Date(starts_at).toISOString()).sort())
      .toEqual(dates.map(({ starts_at }) => starts_at).sort())

    // The action on the phone-width overview advances from setup to sales.
    await page.goto(draftPath)
    const manageSales = page.getByRole("link", { name: "Manage sales", exact: true })
    await expect(manageSales).toHaveCount(1)
    await manageSales.click()
    await expectView(page).toHaveURL(`${config.baseUrl}${draftPath}/orders`)
    await expectView(page.getByRole("heading", { name: "Orders & attendees", exact: true })).toBeVisible()
    await page.setViewportSize(desktopViewport)

    // Fresh buyer browser state; the UAT Access gate remains handled by the fixture.
    await page.context().clearCookies()
    await page.goto(`/events/${slug}`)
    await expect(page.getByRole("heading", { name: DRAFT_TITLE, exact: true }).first()).toBeVisible()
    const schedule = page.getByRole("list", { name: "Scheduled dates", exact: true })
    await expect(schedule.getByRole("listitem")).toHaveCount(2)
    for (const [index, date] of dates.entries()) {
      await expect(schedule.locator("time").nth(index)).toHaveAttribute("datetime", date.starts_at)
    }
    await page.setViewportSize(phoneViewport)
    await expect(schedule.getByRole("listitem")).toHaveCount(2)
    for (const [index, date] of dates.entries()) {
      await expect(schedule.locator("time").nth(index)).toHaveAttribute("datetime", date.starts_at)
    }
    await page.setViewportSize(desktopViewport)
    await page.getByRole("button", { name: /continue|get tickets/i }).last().click()
    const picker = page.getByRole("dialog", { name: "Tickets" })
    await expect(picker.getByText(freeType, { exact: true })).toBeVisible()
    await expect(picker.getByText(/^(?:Free|R\s*0(?:[.,]00)?)$/i).first()).toBeVisible()
  })
})

test.describe("organizer draft UAT harness", () => {
  test("stays inert unless the shared target is explicitly acknowledged", () => {
    if (config.ready) {
      expect(config.sharedEnvironmentAcknowledged).toBe(true)
      expect(config.projectRefMatches).toBe(true)
      expect(config.baseUrl).toBeTruthy()
      return
    }

    expect(
      config.missing.length > 0 ||
        !config.sharedEnvironmentAcknowledged ||
        !config.projectRefMatches ||
        process.env.E2E_STRICT !== "1",
    ).toBe(true)
  })
})
