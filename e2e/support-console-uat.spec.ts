import { randomBytes, randomUUID } from "node:crypto"

import { expect, test } from "./support/fixtures"
import { createUatAdmin, readAuthenticatedUatConfig } from "./support/uat-auth"

const config = readAuthenticatedUatConfig()
const base = "https://uat.ticketiv.app"
const publicFixtureOrg = "da7a0000-0000-4000-8000-000000000001"
const publicFixtureTicketType = "da7a0004-0000-4000-8000-000000000004"

test("support finds the seeded order and opens ticket recovery without sending", async ({ page }) => {
  test.skip(process.env.E2E_STRICT !== "1", "Requires isolated Ticketiv UAT.")
  expect(config.ready, "Requires isolated UAT database and explicit opt-in.").toBe(true)
  expect(config.baseUrl, "Only the isolated Ticketiv UAT web app is allowed.").toBe(base)

  const admin = createUatAdmin(config)
  const email = `uat-support-${randomBytes(12).toString("hex")}@uat.ticketiv.invalid`
  const orderId = randomUUID()
  const ticketId = randomUUID()
  const orderPath = `/super-admin/order/${orderId}`
  const buyerEmail = `uat-support-buyer-${orderId}@uat.ticketiv.invalid`
  // The database canonicalizes ticket codes to uppercase on insert.
  const ticketCode = `UAT-SUPPORT-${ticketId.toUpperCase()}`
  const password = `Tiv-${randomBytes(24).toString("base64url")}!9a`
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user?.id) throw new Error("Unable to provision a synthetic UAT support user.")
  const userId = data.user.id

  try {
    // Other specs reset the shared paid-order fixture. Own the order and ticket
    // here, using only the public event fixture that their cleanup preserves.
    const order = await admin.from("orders").insert({
      id: orderId, org_id: publicFixtureOrg, buyer_email: buyerEmail, email: buyerEmail,
      total_cents: 15000, subtotal_cents: 15000, item_count: 1,
      currency: "ZAR", status: "paid", channel: "online",
    })
    if (order.error) throw new Error("Unable to create the run-owned UAT order.")

    const ticket = await admin.from("order_items").insert({
      id: ticketId, order_id: orderId, ticket_type_id: publicFixtureTicketType,
      ticket_code: ticketCode, status: "issued",
    })
    if (ticket.error) throw new Error("Unable to create the run-owned UAT ticket.")

    const access = await admin.from("admin_users").insert({ user_id: userId, role_tier: "support_admin", active: true })
    if (access.error) throw new Error("Unable to grant support role to the synthetic UAT user.")

    await page.goto("/super-admin/login")
    await page.getByLabel("Email address *").fill(email)
    await page.getByLabel("Password *").fill(password)
    await page.getByRole("button", { name: /^Log in$/ }).click()
    await expect(page).toHaveURL(`${base}/super-admin`, { timeout: 30_000 })
    await expect(page.getByRole("search")).toHaveCount(1)

    const fixture = await admin.from("order_items").select("order_id,status,ticket_code").eq("id", ticketId).single()
    expect(fixture.error, "Run-owned ticket must exist before browser search.").toBeNull()
    expect(fixture.data).toEqual({ order_id: orderId, status: "issued", ticket_code: ticketCode })

    await page.goto("/super-admin/search")
    const search = page.getByRole("search", { name: "Admin search", exact: true })
    await expect(page.getByRole("search")).toHaveCount(1)
    await search.getByRole("searchbox").fill(buyerEmail)
    await search.getByRole("button", { name: "Search", exact: true }).click()

    const result = page.getByRole("region", { name: "Results" }).getByRole("link").and(page.locator(`a[href="${orderPath}"]`))
    await expect(result).toBeVisible()
    await result.click()
    await expect(page).toHaveURL(`${base}${orderPath}`)
    await expect(page.getByText("What happened", { exact: true })).toBeVisible()
    await expect(page.getByText(ticketCode, { exact: true })).toBeVisible()

    await expect(page.getByRole("button", { name: /^Reissue a ticket/ })).toBeEnabled()
    await page.getByRole("button", { name: /^Resend tickets/ }).click()
    const recoveryForm = page.locator("form").filter({ has: page.getByLabel("Reason (saved to the audit log)") })
    await expect(recoveryForm.getByRole("button", { name: "Resend tickets", exact: true })).toBeDisabled()
    await recoveryForm.getByLabel("Reason (saved to the audit log)").fill("Synthetic order recovery verification")
    await expect(recoveryForm.getByRole("button", { name: "Resend tickets", exact: true })).toBeEnabled()
    // Do not submit: this test must not deliver email or change ticket state.
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/super-admin/search\\?q=${encodeURIComponent(buyerEmail)}import { randomBytes, randomUUID } from "node:crypto"

import { expect, test } from "./support/fixtures"
import { createUatAdmin, readAuthenticatedUatConfig } from "./support/uat-auth"

const config = readAuthenticatedUatConfig()
const base = "https://uat.ticketiv.app"
const publicFixtureOrg = "da7a0000-0000-4000-8000-000000000001"
const publicFixtureTicketType = "da7a0004-0000-4000-8000-000000000004"

test("support finds the seeded order and opens ticket recovery without sending", async ({ page }) => {
  test.skip(process.env.E2E_STRICT !== "1", "Requires isolated Ticketiv UAT.")
  expect(config.ready, "Requires isolated UAT database and explicit opt-in.").toBe(true)
  expect(config.baseUrl, "Only the isolated Ticketiv UAT web app is allowed.").toBe(base)

  const admin = createUatAdmin(config)
  const email = `uat-support-${randomBytes(12).toString("hex")}@uat.ticketiv.invalid`
  const orderId = randomUUID()
  const ticketId = randomUUID()
  const orderPath = `/super-admin/order/${orderId}`
  const buyerEmail = `uat-support-buyer-${orderId}@uat.ticketiv.invalid`
  // The database canonicalizes ticket codes to uppercase on insert.
  const ticketCode = `UAT-SUPPORT-${ticketId.toUpperCase()}`
  const password = `Tiv-${randomBytes(24).toString("base64url")}!9a`
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user?.id) throw new Error("Unable to provision a synthetic UAT support user.")
  const userId = data.user.id

  try {
    // Other specs reset the shared paid-order fixture. Own the order and ticket
    // here, using only the public event fixture that their cleanup preserves.
    const order = await admin.from("orders").insert({
      id: orderId, org_id: publicFixtureOrg, buyer_email: buyerEmail, email: buyerEmail,
      total_cents: 15000, subtotal_cents: 15000, item_count: 1,
      currency: "ZAR", status: "paid", channel: "online",
    })
    if (order.error) throw new Error("Unable to create the run-owned UAT order.")

    const ticket = await admin.from("order_items").insert({
      id: ticketId, order_id: orderId, ticket_type_id: publicFixtureTicketType,
      ticket_code: ticketCode, status: "issued",
    })
    if (ticket.error) throw new Error("Unable to create the run-owned UAT ticket.")

    const access = await admin.from("admin_users").insert({ user_id: userId, role_tier: "support_admin", active: true })
    if (access.error) throw new Error("Unable to grant support role to the synthetic UAT user.")

    await page.goto("/super-admin/login")
    await page.getByLabel("Email address *").fill(email)
    await page.getByLabel("Password *").fill(password)
    await page.getByRole("button", { name: /^Log in$/ }).click()
    await expect(page).toHaveURL(`${base}/super-admin`, { timeout: 30_000 })
    await expect(page.getByRole("search")).toHaveCount(1)

    const fixture = await admin.from("order_items").select("order_id,status,ticket_code").eq("id", ticketId).single()
    expect(fixture.error, "Run-owned ticket must exist before browser search.").toBeNull()
    expect(fixture.data).toEqual({ order_id: orderId, status: "issued", ticket_code: ticketCode })

    await page.goto("/super-admin/search")
    const search = page.getByRole("search", { name: "Admin search", exact: true })
    await expect(page.getByRole("search")).toHaveCount(1)
    await search.getByRole("searchbox").fill(buyerEmail)
    await search.getByRole("button", { name: "Search", exact: true }).click()

    const result = page.getByRole("region", { name: "Results" }).getByRole("link").and(page.locator(`a[href="${orderPath}"]`))
    await expect(result).toBeVisible()
    await result.click()
    await expect(page).toHaveURL(`${base}${orderPath}`)
    await expect(page.getByText("What happened", { exact: true })).toBeVisible()
    await expect(page.getByText(ticketCode, { exact: true })).toBeVisible()

    await expect(page.getByRole("button", { name: /^Reissue a ticket/ })).toBeEnabled()
    await page.getByRole("button", { name: /^Resend tickets/ }).click()
    const recoveryForm = page.locator("form").filter({ has: page.getByLabel("Reason (saved to the audit log)") })
    await expect(recoveryForm.getByRole("button", { name: "Resend tickets", exact: true })).toBeDisabled()
    await recoveryForm.getByLabel("Reason (saved to the audit log)").fill("Synthetic order recovery verification")
    await expect(recoveryForm.getByRole("button", { name: "Resend tickets", exact: true })).toBeEnabled()
))
    await expect(search.getByRole("searchbox")).toHaveValue(buyerEmail)
    await expect(result).toBeVisible()
  } finally {
    const ticketCleanup = await admin.from("order_items").delete().eq("id", ticketId)
    const orderCleanup = await admin.from("orders").delete().eq("id", orderId)
    const grant = await admin.from("admin_users").delete().eq("user_id", userId)
    const login = await admin.auth.admin.deleteUser(userId)
    if (ticketCleanup.error || orderCleanup.error || grant.error || login.error) {
      throw new Error("Unable to clean up one or more run-owned UAT support fixtures.")
    }
  }
})
