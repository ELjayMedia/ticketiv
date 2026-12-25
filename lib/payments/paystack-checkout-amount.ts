// Paystack accepts amounts in minor units. See https://paystack.com/docs/v2/api/supported-currencies
const MIN_AMOUNT_BY_CURRENCY: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["GHS", [10, "GHS 0.10"]],
  ["KES", [300, "KES 3.00"]],
  ["NGN", [5000, "NGN 50.00"]],
  ["USD", [200, "USD 2.00"]],
  ["XOF", [1, "XOF 1"]],
  ["ZAR", [100, "R1.00"]],
])

/** Validate the persisted, post-discount total without rounding or changing what the buyer pays. */
export function assertPaystackCheckoutAmount(amountMinor: number, currency: string): void {
  if (amountMinor === 0) {
    throw new Error("No payment is due on this order. If a free claim option is available, use it to get your ticket.")
  }
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new Error("The checkout total is invalid. Please contact support.")
  }
  const minimum = MIN_AMOUNT_BY_CURRENCY.get(currency)
  if (minimum && amountMinor < minimum[0]) {
    throw new Error(`Paystack payments must be at least ${minimum[1]}. Choose a different payment method if available.`)
  }
}
