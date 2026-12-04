import { randomBytes } from "node:crypto"

import { expect, test } from "./support/fixtures"
import { createUatAdmin, readAuthenticatedUatConfig } from "./support/uat-auth"

const config = readAuthenticatedUatConfig()
const base = "https://uat.ticketiv.app"
const orderPath = "/super-admin/order/da7a0005-0000-4000-8000-000000000001"
const buyerEmail = "uat-buyer1@uat.ticketiv.invalid"

test("support finds the seeded order and opens ticket recovery without sending", async ({ page }) => {
  test.skip(process.env.E2E_STRICT !== "1", "Requires isolated Ticketiv UAT.")
  expect(config.ready, "Requires isolated UAT database and explicit opt-in.").toBe(true)
  expect(config.baseUrl, "Only the isolated Ticketiv UAT web app is allowed.").toBe(base)

  const admin = createUatAdmin(config)
  const email = `uat-support-${randomBytes(12).toString("hex")}@uat.ticketiv.invalid`
  const password = `Tiv-${randomBytes(24).toString("base64url")}!9a`
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
  if (error || !data.user?.id) throw new Error("Unable to provision a synthetic UAT support user.")
  const userId = data.user.id

  try {
    const access = await admin.from("admin_users").insert({ user_id: userId, role_tier: "support_admin", active: true })
    if (access.error) throw new Error("Unable to grant support role to the synthetic UAT user.")

    await page.goto("/super-admin/login")
    await page.getByLabel("Email address *").fill(email)
    await page.getByLabel("Password *").fill(password)
    await page.getByRole("button", { name: /^Log in$/ }).click()
    await expect(page).toHaveURL(`${base}/super-admin`, { timeout: 30_000 })

    await page.goto("/super-admin/search")
    const search = page.getByRole("search").filter({ has: page.locator("#admin-search") })
    await search.getByRole("searchbox").fill(buyerEmail)
    await search.getByRole("button", { name: "Search", exact: true }).click()

    const result = page.getByRole("region", { name: "Results" }).getByRole("link").and(page.locator(`a[href="${orderPath}"]`))
    await expect(result).toBeVisible()
    await result.click()
    await expect(page).toHaveURL(`${base}${orderPath}`)
    await expect(page.getByText("What happened", { exact: true })).toBeVisible()
    await expect(page.getByText("UAT-PAID-0001", { exact: true })).toBeVisible()

    await expect(page.getByRole("button", { name: /^Reissue a ticket/ })).toBeEnabled()
    await page.getByRole("button", { name: /^Resend tickets/ }).click()
    const recoveryForm = page.locator("form").filter({ has: page.getByLabel("Reason (saved to the audit log)") })
    await expect(recoveryForm.getByRole("button", { name: "Resend tickets", exact: true })).toBeDisabled()
    await recoveryForm.getByLabel("Reason (saved to the audit log)").fill("Synthetic order recovery verification")
    await expect(recoveryForm.getByRole("button", { name: "Resend tickets", exact: true })).toBeEnabled()
    // Do not submit: this test must not deliver email or change ticket state.
  } finally {
    const grant = await admin.from("admin_users").delete().eq("user_id", userId)
    const login = await admin.auth.admin.deleteUser(userId)
    if (grant.error || login.error) throw new Error("Unable to clean up the synthetic UAT support user.")
  }
})
