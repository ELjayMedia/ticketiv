-- TICK-465: let a waitlist checkout reach Paystack and finish.
--
-- fn_create_waitlist_checkout_order sets the offer to 'checkout_pending', and
-- fn_complete_waitlist_after_payment(_webhook) sets it to 'fulfilled'. The
-- table's check constraint only allowed active, offered, converted, expired
-- and cancelled, so both statements were refused and no waitlist checkout
-- could ever be paid for. The UAT preflight on 27 Dec 2026 confirmed both
-- refusals (in a rolled-back transaction).
--
-- The two statuses the functions already write are added. Every existing
-- value stays allowed, so no row needs changing.
--
-- Additive only. Rollback: put the old constraint back once no row holds
-- either new status.

alter table public.waitlists drop constraint if exists waitlists_status_check;
alter table public.waitlists
  add constraint waitlists_status_check
  check (status = any (array[
    'active'::text,
    'offered'::text,
    'checkout_pending'::text,
    'converted'::text,
    'fulfilled'::text,
    'expired'::text,
    'cancelled'::text
  ]));

comment on constraint waitlists_status_check on public.waitlists is
  'TICK-465: includes checkout_pending (set by fn_create_waitlist_checkout_order) and fulfilled (set by the waitlist completion functions).';
