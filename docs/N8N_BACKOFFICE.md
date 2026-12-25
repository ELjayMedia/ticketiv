# n8n back office: nightly totals (TICK-544)

n8n records Ticketiv's money in Perfex as one total per rail each night
(AGENCY-143, AGENCY-152; flows in infrastructure PR #73). Ticketiv only answers
with sums and counts. No fan, buyer or attendee details leave Ticketiv.

SMS (MSQUARED) and email (Resend) are not part of this: they stay in Ticketiv's
own code.

## Switch it on

1. Set `N8N_BACKOFFICE_SECRET` in Coolify (32+ random characters), the same value
   as n8n's Ticketiv signing credential. Without it the route answers 404.
2. In n8n's `backoffice.platforms` table, set `totals_url` for `ticketiv` to
   `https://<site>/api/v1/integrations/n8n/daily-totals`.

## Request

`GET /api/v1/integrations/n8n/daily-totals?date=YYYY-MM-DD`

| Header | Value |
| --- | --- |
| `x-connect-platform` | `ticketiv` |
| `x-connect-timestamp` | Unix seconds, within 5 minutes |
| `x-connect-signature` | `sha256=` + hex HMAC-SHA256 of `<timestamp>.date=<date>` |

`401` bad signature, `422` bad date, `503` database unavailable.

## Answer

```json
{
  "date": "2026-12-23",
  "currency": "SZL",
  "rails": [
    { "rail": "momo", "gross": 225.5, "count": 2, "fees": 3, "refunds": 50 },
    { "rail": "paystack", "gross": 200, "count": 1, "fees": 5.9, "refunds": 0 }
  ],
  "sms_sent": 42,
  "other_currency_records": 0
}
```

Amounts are emalangeni. Rand (all Paystack sales) counts one to one, because the
lilangeni is pegged to it. The day is the Eswatini calendar day (00:00 to 24:00, UTC+2).

| Field | Source |
| --- | --- |
| `gross`, `count` | `payments` with status succeeded, refunded or chargeback, created that day. A payment refunded later still counts as money taken on its day. |
| `fees` | `orders.processor_fee_cents` of those payments' orders (the rail's fee) |
| `refunds` | `refunds` with status processed, processed that day, on the rail of the original payment |
| `sms_sent` | `notifications` sent by SMS that day |
| `other_currency_records` | payments or refunds in neither SZL nor ZAR, left out of the sums |

Rails: `momo`, `paystack`; DeltaPay and any other provider are reported as `other`.

## Not in this part

The pushed events (organiser details, settlement ready, payout sent) and the
resend tickets call for the Chatwoot bot are the next parts of TICK-544.
