# Day-specific admission pilot

**Do not merge or enable this foundation on a deployed environment until the
schema rollout and scanner paths below have been verified.** This change
does not create dated tickets, change existing ticket validity, or affect
payment settings. The new scope has no organizer write path yet.

## First slice

Each day-specific general-admission ticket type has one event date. Separate
ticket types retain their own prices and inventory locks and can coexist in
one order. The schema rejects dates from a different event and keeps validity
fixed after creation. The shared mobile/desktop picker groups configured tickets by date and keeps selected tickets when switching days. QR admission uses server time, accepts overnight sessions
until their actual end, and does not consume the ticket on the wrong day.
Scoped tickets are excluded from the QR offline manifest; an online scanner and
a documented gate fallback are required for the first pilot.

## Required before a buyer-facing rollout

1. Organizer setup: choose a session when creating a day ticket; validate
   same-event scope and general admission. Do not use the existing
   delete-and-recreate schedule editor for linked dates. Add a stable edit
   or explicit reschedule flow and show a useful error before edits fail.
2. Carry the picker date through checkout, confirmation, email and ticket views.
   Check purchase and fulfillment availability per session on the server.
3. All-days passes are a separate entitlement with one admission per covered
   session. Reserve capacity on every covered day atomically before enabling
   pass sales; do not model the pass as a legacy ticket or simply sum quotas.
4. Verify gate entry across every supported scan path. The existing TapBand
   and offline workflows are not the scoped pilot path. Do not permit dated
   products in those channels until the same entitlement checks are enforced.
5. Apply only to isolated UAT after review and a recovery point. Prove two
   consecutive dates (including an overnight interval), mixed-day cart,
   independent sellout, dated order lines and QR display, wrong-day rejection
   without consumption, on-day admission and duplicate rejection. No live
   money or production promotion.
