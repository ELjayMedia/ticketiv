import { test, expect } from "./support/fixtures"

// TICK-334 / TICK-407 — buyer happy path: discovery → event detail →
// checkout → Paystack hosted-payment handoff.
//
// This browser spec proves that the attendee journey reaches the real payment
// initialization boundary. The database-asserted money-path lifecycle suite
// separately proves that successful completion writes exactly one payment,
// marks the order paid, issues the ticket, balances the ledger and remains
// idempotent on redelivery. Together those two checks form the blocking launch
// gate; a CTA-only smoke is not sufficient evidence.

const STRICT_E2E = process.env.E2E_STRICT === "1"
const LOCAL_WITHOUT_SUPABASE =
  !process.env.PLAYWRIGHT_BASE_URL && !process.env.NEXT_PUBLIC_SUPABASE_URL
const SEEDED_CHECKOUT_ENV = [
  "E2E_TEST_EVENT_SLUG",
  "E2E_TEST_BUYER_EMAIL",
  "E2E_PAYSTACK_TEST_KEY",
] as const

function missingSeededCheckoutEnv() {
  return SEEDED_CHECKOUT_ENV.filter((key) => !process.env[key]?.trim())
}

test("discover page renders event cards", async ({ page }) => {
  const res = await page.goto("/")
  expect(res?.ok()).toBeTruthy()
  await expect(page).toHaveTitle(/Discover|Ticketiv/i)
})

test("missing event links render the recovery page and keep tickets protected", async ({ page }) => {
  const response = await page.goto("/events/uat-missing-event-" + crypto.randomUUID())
  // Next can send 200 if the shell streamed before the event lookup finished.
  expect([200, 404]).toContain(response?.status())
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible()
  await page.getByRole("link", { name: "View my tickets" }).click()
  await expect(page).toHaveURL(/\/login\?from=%2Ftickets/i)
})

test("an event card leads to an event detail page", async ({ page }) => {
  test.setTimeout(100_000)
  test.skip(
    LOCAL_WITHOUT_SUPABASE && !STRICT_E2E,
    "Local event detail needs Supabase env; deployed/seeded targets still run this smoke.",
  )

  const firstEvent = page.locator('a[href^="/events/"]').first()
  let eventCardCount = 0

  if (STRICT_E2E) {
    // Discover is ISR-cached for 60 seconds. Shared UAT seeds after deployment,
    // so allow one stale-while-revalidate cycle rather than treating an older
    // empty page as a missing database fixture.
    await expect
      .poll(
        async () => {
          await page.goto(`/?uat_refresh=${Date.now()}`)
          return (eventCardCount = await firstEvent.count())
        },
        {
          timeout: 80_000,
          intervals: [5_000],
          message: "Strict E2E requires at least one public seeded event card.",
        },
      )
      .toBeGreaterThan(0)
  } else {
    await page.goto("/")
    eventCardCount = await firstEvent.count()
  }

  if (eventCardCount === 0) {
    test.skip(true, "No public events in this environment — needs seeded data.")
  }

  const href = await firstEvent.getAttribute("href")
  expect(href, "event card should have an href").toBeTruthy()
  const res = await page.goto(href!)
  expect(res?.ok(), "event detail page should return 2xx").toBeTruthy()
  await expect(page).toHaveURL(/\/events\//)
  await expect(page.locator("h1").first()).toHaveText(/\S/)
})

test("seeded checkout prerequisites are present when strict E2E is enabled", async () => {
  test.skip(!STRICT_E2E, "Set E2E_STRICT=1 once seeded UAT is ready to make the money path blocking.")
  expect(missingSeededCheckoutEnv()).toEqual([])
})

test.describe("seeded guest checkout → hosted payment handoff", () => {
  const missing = missingSeededCheckoutEnv()

  test.skip(
    missing.length > 0 && !STRICT_E2E,
    `Requires seeded UAT env: ${missing.join(", ")}.`,
  )

  test("opens Paystack hosted checkout for a paid ticket", async ({ page }, testInfo) => {
    const mobile = testInfo.project.name.startsWith("mobile-")
    // Event page → selection → seat hold → checkout → provider initialization is
    // several server round trips against the seeded UAT project.
    test.setTimeout(180_000)
    expect(missing, "Seeded checkout environment must be complete.").toEqual([])

    const eventSlug = process.env.E2E_TEST_EVENT_SLUG!
    const buyerEmail = process.env.E2E_TEST_BUYER_EMAIL!

    const checkoutCta = page.getByRole("button", { name: /continue|get tickets/i }).last()
    const picker = mobile
      ? page.getByRole("region", { name: "Tickets", exact: true })
      : page.getByRole("dialog", { name: "Tickets" })
    if (STRICT_E2E) {
      await expect
        .poll(
          async () => {
            await page.goto(`/events/${encodeURIComponent(eventSlug)}?uat_refresh=${Date.now()}`)
            return mobile ? picker.count() : checkoutCta.count()
          },
          {
            timeout: 80_000,
            intervals: [5_000],
            message: "Seeded event detail should expose the checkout action after ISR refresh.",
          },
        )
        .toBeGreaterThan(0)
    } else {
      await page.goto(`/events/${encodeURIComponent(eventSlug)}`)
    }
    await expect(page.locator("h1").first()).toHaveText(/\S/)
    if (mobile) {
      // Scroll the section rather than requiring the sticky jump button to
      // remain visible after the region is already in view.
      await picker.scrollIntoViewIfNeeded()
      await expect(page.getByRole("dialog", { name: "Tickets" })).toHaveCount(0)
    } else {
      await expect(checkoutCta).toBeEnabled()
      await checkoutCta.click()
    }

    // Both presentations submit the same serialized cart and create the hold.
    await expect(picker).toBeVisible()
    const quantityButtons = picker.getByRole("button", { name: "Increase" })
    await expect(quantityButtons.first()).toBeVisible()
    const pickerCheckout = picker.getByRole("button", { name: "Check out", exact: true })
    if (!await pickerCheckout.isVisible()) {
      await quantityButtons.and(page.locator(":enabled")).first().click()
    }
    await expect(pickerCheckout).toBeEnabled()
    await pickerCheckout.click()
    await page.waitForURL(/\/events\/[^/]+\/checkout/)

    const checkoutUrl = new URL(page.url())
    expect(checkoutUrl.searchParams.get("hold_failed"), "seat-hold creation must not fail").not.toBe("1")
    expect(checkoutUrl.searchParams.get("hold"), "checkout must carry an active seat hold").toBeTruthy()

    // Mobile and desktop checkout trees are both mounted, with CSS hiding one.
    // Checkout asks only for the email the tickets go to; fill the visible
    // field like a user, then assert the gates that control the payment CTA
    // before crossing the provider boundary.
    const buyerEmailField = page.locator('input[type="email"]:visible').first()
    await expect(buyerEmailField).toBeVisible()
    await buyerEmailField.click()
    await buyerEmailField.fill("")
    await buyerEmailField.pressSequentially(buyerEmail)
    await expect(buyerEmailField).toHaveValue(buyerEmail)

    // The checkout component enables payment when React has a valid buyer
    // email and an active hold. These assertions make CI failures
    // diagnostic rather than hiding a hydration/state regression.
    await expect(buyerEmailField, "buyer email must remain populated in the controlled checkout form").toHaveValue(buyerEmail)
    await expect(page.getByText(/your seats are held for/i), "seat hold must remain active before payment").toBeVisible()

    const paymentCta = page.getByRole("button", { name: /continue to payment/i })
    await expect(paymentCta).toBeEnabled({ timeout: 10_000 })
    await paymentCta.click()

    // This fixture is paid. A Ticketiv confirmation is not evidence that
    // Paystack initialized; require the actual HTTPS hosted checkout.
    let outcome = "waiting"
    await expect
      .poll(
        async () => {
          const current = new URL(page.url())
          if (current.origin === "https://checkout.paystack.com") {
            return (outcome = "Paystack hosted checkout")
          }
          if (/^\/orders\/[^/]+\/confirmation\/?$/.test(current.pathname)) {
            return (outcome = "Ticketiv confirmation without a Paystack handoff")
          }
          // Ignore Next.js's route announcer: it is also role="alert" and
          // reads the page title ("Checkout · Ticketiv").
          const alert = page.locator('[role="alert"]:visible:not(#__next-route-announcer__)').first()
          if (await alert.count()) return (outcome = `checkout error: ${(await alert.innerText()).trim()}`)
          return (outcome = "waiting")
        },
        { timeout: 25_000, message: "checkout should reach Paystack or surface a checkout error" },
      )
      .not.toBe("waiting")
    expect(outcome, "a paid checkout must reach Paystack").toBe("Paystack hosted checkout")
  })
})
