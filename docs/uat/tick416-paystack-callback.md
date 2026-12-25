# TICK-416: Paystack test-mode callback acceptance

This is a UAT-only runbook. Use an isolated synthetic order on `uat.ticketiv.app` backed by the independently verified `uat-api.ticketiv.app` database. Never use `ticketiv.app`, a production/live key, or any real buyer. Do not close TICK-416 on checkout redirects, database-only simulations, or a provider ping.

## 1. Preflight and ingress
- Record the exact deployed UAT revision, current test-mode webhook destination and rollback owner. Coordinate with other test integrations before changing the sandbox destination; prefer a separate test-mode endpoint when supported. Keep live settings unchanged.
- From the Cloudflare/host administrator’s session, configure a dedicated callback-only ingress to the existing `/api/payments/paystack/webhook` handler. Limit ingress to the exact UAT path, POST, and Paystack’s currently documented sources where supported. No wildcard, new routes to the database, or changes to UAT admin/auth/API protections. Keep the app’s Paystack signature verification mandatory. If those bounds cannot be guaranteed, stop.
- Confirm the intended sandbox key mode and header match the deployed verifier. The existing adapter accepts Paystack’s legacy `x-paystack-signature`. Paystack’s current docs also describe its newer timestamped header; if the sandbox emits only that header, stop for a reviewed adapter change. Do not weaken validation or place a signing secret in Jira/chat. See [Paystack webhook documentation](https://paystack.com/docs/payments/webhooks/) and [Cloudflare application paths](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/).
- Confirm anonymous requests to the UAT home, admin and neighboring API routes still require Access. Any unsigned callback that reaches the origin must be rejected and must not create a receipt. Do not proceed on redirects, unexpected 2xx, or environment ambiguity.

## 2. Prove Paystack completes the order
1. Create one synthetic paid-price order with a controlled test inbox and only a Paystack test card. Record its pending attempt/reference before payment. Do not open the buyer return URL or trigger confirmation polling/internal completion until after the callback has settled the order; those can independently complete it.
2. In Paystack test-mode delivery history capture the provider event ID, UTC delivery time, endpoint and 2xx response. In Ticketiv capture one authenticated, processed receipt correlated to that same order and provider reference, a succeeded attempt linked to one succeeded payment, paid order, expected issued tickets, balanced payment-linked ledger, one buyer notification/delivery intent and a working ticket in the controlled inbox.
3. Resend **that one event** from Paystack. Compare the before/after counts and keep only redacted evidence: no additional payment, ledger rows, ticket codes, notifications or delivery. No bulk resend. Recheck that the browser return works afterwards.
4. Capture matrix evidence and clean up exactly the synthetic scope. Preserve sanitized receipt evidence and restore the prior test-mode URL/remove the temporary ingress unless it is an approved durable sandbox endpoint. Do not restore or change live configuration.

## 3. Remaining cases and closure evidence

| Cases | Evidence to capture |
| --- | --- |
| C1–C2 | Cancel and retry against the sandbox; one logical order, no issued items on cancel, one successful payment on retry. |
| C3–C5 | Controlled delayed callback, exact provider redelivery, and retry after a temporary handling failure. Record provider delivery and processed receipt separately from CI mocks. |
| C6–C7 | Use isolated fixtures with a sandbox-only or local test configuration for amount/signature rejection; never send artificial payment events to a hosted callback. No order or ticket effects on rejection. |
| C8–C10 | Isolated UAT checkout concurrency, inventory and promo-cap evidence; distinguish local/database proof from the provider journey. |
| C11–C12 | Balanced payment-linked ledger and partial-failure replay without repeated payment, ticket or delivery. |

Attach the deployed revision, blocking run, synthetic references, delivery/receipt timestamps, before/after counts and cleanup result to TICK-416. No signatures, raw payment payloads, credentials, card data, QR codes, or customer identifiers. The Paystack live-mode activation and real-money smoke are separate decisions and remain out of scope.
