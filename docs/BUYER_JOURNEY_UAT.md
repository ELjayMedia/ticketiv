# Buyer journey: UAT sign-off

Goal: a new buyer on a mobile phone can go from a shared event link to an issued ticket without switching to a separate ticket-selection screen or signing up. The desktop picker and existing buyer capabilities remain available.

## Run in isolated UAT, never with actual customer data or live payment credentials

- **Ordinary purchase:** open a shared event URL logged out → choose ticket types and quantities inline → check the quoted total → enter an email and pay with an approved test provider → reopen the issued ticket and its QR. Confirm that the correct order and ticket are issued once.
- **Discovery and return:** open Upcoming, use category/date/location/Free and Past filters, clear filters, open an artist or venue, and find Friends under You. Open a paid order again via My Tickets or Orders.
- **Edge cases:** test a mixed cart, a promo code, a free booking, an event with one and with multiple eligible methods, split-payment instructions when ticket types share no method, sold out/waitlist, an expired hold (the cart comes back without the old hold), pending/top-level payment status, and a failed payment retry. Check that the booked amount matches the shown total and that pending orders never invite a duplicate pay attempt.
- **After the sale:** reopen QR on event day, locate directions and event updates, and find transfer, resale, receipts, refund information and support. Verify access boundaries for guest, logged-in and transferred tickets; never use another buyer's data.
- **Responsive:** check one compact Android viewport and one desktop viewport, with keyboard navigation at least once. Check exact old and new viewport widths around the mobile breakpoint.

## First-time buyer comparison

Ask five willing first-time buyers to complete the same test purchase from a shared event link, then reopen the QR. Capture total time, number of taps from invite to payment and payment to QR, places they hesitated, and completion without help. Compare against the previous build under the same conditions. Record aggregate results and fixes on the UAT acceptance ticket; do not store individual payment details.

Passing pull-request checks, a deployed UAT image, provider test settlement and a successful first-time-buyer test are separate claims. Keep receipts for each.
