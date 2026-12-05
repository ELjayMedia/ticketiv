import { randomUUID } from "node:crypto"

import { expect, test } from "./support/fixtures"
import type { SupabaseClient } from "@supabase/supabase-js"

import {
  UAT_ORGS,
  UAT_PERSONAS,
  createUatAdmin,
  provisionUatLogin,
  readAuthenticatedUatConfig,
  seedUatFixtures,
  signInUatPersona,
  teardownUatFixtures,
} from "./support/uat-auth"

// TICK-334 — prove the launch-critical organizer entry path without ever
// publishing into the shared production-backed Supabase project.
//
// The browser creates one uniquely named private draft through Ticketiv's real
// organizer UI, opens the Publish step, and proves both the disabled UI and the
// server route refuse publication while required readiness checks are missing.
// The exact draft is deleted before the fixed UAT fixture teardown runs.

const config = readAuthenticatedUatConfig()
const OWNER = UAT_PERSONAS.owner
const DRAFT_TITLE = `E2E TICK-334 draft ${randomUUID()}`

let admin: SupabaseClient | null = null
let login: Awaited<ReturnType<typeof provisionUatLogin>> | null = null
let draftEventId: string | null = null
let seeded = false

function shouldRun(projectName: string) {
  return config.ready && projectName === "desktop-chromium"
}

async function cleanupDraft() {
  if (!admin) return

  let query = admin
    .from("events")
    .delete()
    .eq("org_id", UAT_ORGS.alpha)
    .eq("title", DRAFT_TITLE)

  if (draftEventId) query = query.eq("id", draftEventId)

  const [removed, notices] = await Promise.all([
    query,
    draftEventId
      ? admin.from("notifications").delete().like("dedupe_key", `event_published:${draftEventId}:%`)
      : Promise.resolve({ error: null }),
  ])
  if (removed.error) throw new Error(`Unable to remove organizer E2E event: ${removed.error.message}`)
  if (notices.error) throw new Error(`Unable to remove synthetic organizer notices: ${notices.error.message}`)
}

test.describe("organizer draft creation and publish guard", () => {
  test.describe.configure({ mode: "serial" })

  test.beforeAll(async ({}, workerInfo) => {
    if (!shouldRun(workerInfo.project.name)) return

    admin = createUatAdmin(config)
    await seedUatFixtures(admin)
    seeded = true
    login = await provisionUatLogin(admin, OWNER)
  })

  test.afterAll(async ({}, workerInfo) => {
    if (!shouldRun(workerInfo.project.name) || !admin || !seeded) return

    try {
      await cleanupDraft()
    } finally {
      await teardownUatFixtures(admin)
    }
  })

  test("owner cannot publish an incomplete draft, then publishes a complete free event", async ({ page }, testInfo) => {
    test.setTimeout(150_000)
    test.skip(
      !shouldRun(testInfo.project.name),
      "Organizer UAT requires E2E_STRICT=1, E2E_ALLOW_ISOLATED_UAT=1 and allow-listed TEST_SUPABASE_* env; runs on desktop only.",
    )

    if (!login || !admin || !config.baseUrl) {
      throw new Error("Organizer UAT setup did not initialize.")
    }

    const newEventPath = `/orgs/${UAT_ORGS.alpha}/events/new`
    await signInUatPersona({
      page,
      email: login.email,
      password: login.password,
      baseUrl: config.baseUrl,
      nextPath: newEventPath,
    })

    await expect(page.getByRole("heading", { name: "Create event" })).toBeVisible()
    await page.getByLabel("Event name").fill(DRAFT_TITLE)
    await page.getByRole("button", { name: /Continue to Details/i }).click()

    await page.waitForURL((url) =>
      url.pathname.startsWith(`/orgs/${UAT_ORGS.alpha}/events/`) &&
      url.pathname.endsWith("/edit") &&
      url.searchParams.get("step") === "basics",
    )

    const match = new URL(page.url()).pathname.match(
      new RegExp(`^/orgs/${UAT_ORGS.alpha}/events/([0-9a-f-]+)/edit$`, "i"),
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
      org_id: UAT_ORGS.alpha,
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
    const draftPath = `/orgs/${UAT_ORGS.alpha}/events/${draftEventId}`
    await page.goto(draftPath)
    await page.getByRole("link", { name: "Continue setup", exact: true }).click()
    await expect(page).toHaveURL(`${config.baseUrl}${draftPath}/edit?step=basics`)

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
    await page.goto(draftPath)
    const workspace = page.getByRole("navigation", { name: "Workspace", exact: true })
    const money = workspace.getByRole("link", { name: "Money", exact: true })
    await expect(money).toHaveCount(1)
    await expect(workspace.getByRole("link", { name: "Payouts", exact: true })).toHaveCount(0)
    await money.click()
    await expect(page).toHaveURL(`${config.baseUrl}/orgs/${UAT_ORGS.alpha}/finance`)
    await page.getByRole("link", { name: "Payouts", exact: true }).click()
    await expect(page).toHaveURL(`${config.baseUrl}/orgs/${UAT_ORGS.alpha}/payouts`)
    await expect(money).toHaveAttribute("aria-current", "page")

    // Complete only this run's draft. The existing UAT workflow supplies
    // its sandbox publish prerequisite; this test never opens checkout.
    const venue = await admin.from("venues").select("id").eq("org_id", UAT_ORGS.alpha)
      .limit(1).single()
    expect(venue.error, venue.error?.message).toBeNull()
    if (!venue.data) throw new Error("Synthetic venue is missing")
    const members = await admin.from("org_members").select("user_id").eq("org_id", UAT_ORGS.alpha)
      .in("role", ["organizer_owner", "organizer_admin", "organizer", "admin"])
    expect(members.error, members.error?.message).toBeNull()
    const syntheticIds = new Set<string>(Object.values(UAT_PERSONAS).map(({ id }) => id))
    expect(members.data?.every(({ user_id }) => syntheticIds.has(user_id)),
      "Publishing must not generate notifications for non-test members").toBe(true)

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
      venue_id: venue.data.id,
      starts_at: dates[0].starts_at,
      ends_at: dates[1].ends_at,
      cover_image_url: `${config.baseUrl}/favicon.ico`,
      confirmation_message: "Synthetic UAT event. No payments.",
    }).eq("id", draftEventId).eq("org_id", UAT_ORGS.alpha).select("id").single()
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

    await page.goto(`${draftPath}/edit?step=publish`)
    const publishButton = page.getByRole("button", { name: "Publish event", exact: true })
    await expect(publishButton).toBeEnabled()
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

    // Fresh buyer browser state; the UAT Access gate remains handled by the fixture.
    await page.context().clearCookies()
    await page.goto(`/events/${slug}`)
    await expect(page.getByRole("heading", { name: DRAFT_TITLE, exact: true }).first()).toBeVisible()
    const schedule = page.getByRole("list", { name: "Scheduled dates", exact: true })
    await expect(schedule.getByRole("listitem")).toHaveCount(2)
    for (const [index, date] of dates.entries()) {
      await expect(schedule.locator("time").nth(index)).toHaveAttribute("datetime", date.starts_at)
    }
    const previousViewport = page.viewportSize()
    if (!previousViewport) throw new Error("Desktop viewport is not configured")
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(schedule.getByRole("listitem")).toHaveCount(2)
    await page.setViewportSize(previousViewport)
    await page.getByRole("button", { name: /continue|get tickets/i }).last().click()
    const picker = page.getByRole("dialog", { name: "Tickets" })
    await expect(picker.getByText(freeType, { exact: true })).toBeVisible()
    await expect(picker.getByText(/^(?:Free|R\\s*0(?:[.,]00)?)$/i).first()).toBeVisible()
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
