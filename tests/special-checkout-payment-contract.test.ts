import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const read = (path: string) => readFileSync(path, "utf8")

// TICK-465: these screens once created an order and then waited for a payment
// the buyer had no way to make.
describe.each([
  ["resale", "app/(consumer)/resale/checkout/[listingId]", "components/quiet/screens/resale/resale-checkout-action.tsx"],
  ["waitlist", "app/(consumer)/checkout/waitlist/[waitlistId]", "components/quiet/screens/waitlist/waitlist-checkout-action.tsx"],
])("%s checkout reaches Paystack", (_name, route, action) => {
  it("sends the buyer to the payment page from the server action", () => {
    const source = read(`${route}/actions.ts`)
    expect(source).toContain("startSpecialCheckoutPayment(")
    expect(source).toContain("redirect(checkoutUrl)")
  })

  it("offers payment, retry and confirmation, never a dead end", () => {
    const source = read(action)
    expect(source).toContain("Pay with Paystack")
    expect(source).toContain("Try payment again")
    expect(source).toContain("Confirm payment")
    expect(source).not.toContain("Awaiting successful payment")
  })

  it("opens the tickets page only once the paid order is settled", () => {
    const source = read(`${route}/page.tsx`)
    expect(source).toContain("query.reference ?? query.trxref")
    expect(source).toContain("paymentStatus?.isCompleted) redirect(")
  })
})
