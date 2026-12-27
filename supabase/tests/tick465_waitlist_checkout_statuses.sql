-- TICK-465 regression: a waitlist offer can go from offered to checkout to
-- fulfilled. Before the fix the status check refused 'checkout_pending' and
-- 'fulfilled', so every waitlist checkout failed.
-- Run against an ISOLATED database only; rolls back.
--   psql "$TICKETIV_CROSS_ORG_TEST_DB_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/tick465_waitlist_checkout_statuses.sql
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_buyer uuid := gen_random_uuid(); v_org uuid; v_venue uuid; v_event uuid; v_tt uuid; v_wl uuid;
  v_order uuid; v_payment uuid; v_total integer; v_currency text; v_status text;
  v_issued integer; v_already boolean; v_order_status text;
  v_err text; v_out text := ''; v_fail int := 0;
begin
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_buyer, 'wl-' || left(v_buyer::text, 8) || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.organizations (name, slug) values ('Waitlist Org', 'wl-' || left(gen_random_uuid()::text, 8)) returning id into v_org;
  insert into public.venues (name, slug, city) values ('Waitlist Hall ' || left(v_buyer::text, 6), 'wl-hall-' || left(v_buyer::text, 8), 'Mbabane') returning id into v_venue;
  insert into public.events (org_id, venue_id, title, slug, status, visibility, starts_at)
  values (v_org, v_venue, 'Waitlist test', 'wl-' || left(v_buyer::text, 8), 'draft', 'unlisted', now() + interval '7 days') returning id into v_event;
  insert into public.ticket_types (event_id, name, price_cents, quota, currency)
  values (v_event, 'Waitlist seat', 1000, 10, 'ZAR') returning id into v_tt;
  insert into public.waitlists (event_id, ticket_type_id, user_id, email, quantity_requested, status, offer_expires_at)
  values (v_event, v_tt, v_buyer, 'wl-' || left(v_buyer::text, 8) || '@example.test', 1, 'offered', now() + interval '30 minutes')
  returning id into v_wl;

  -- 1. The buyer starts the checkout for their offer.
  perform set_config('request.jwt.claims', json_build_object('sub', v_buyer::text, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  execute 'set local role authenticated';
  begin
    select c.order_id, c.payment_id, c.total_cents, c.currency into v_order, v_payment, v_total, v_currency
      from public.fn_create_waitlist_checkout_order(v_wl) c;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  execute 'reset role';
  select status into v_status from public.waitlists where id = v_wl;
  if v_err is not null or v_status <> 'checkout_pending' or v_total <> 1000 or v_currency <> 'ZAR' then
    v_fail := v_fail + 1;
    v_out := v_out || E'\n  FAIL  checkout created, offer checkout_pending: ' || coalesce(v_err, 'status ' || coalesce(v_status, 'null') || ', total ' || coalesce(v_total::text, 'null'));
  else
    v_out := v_out || E'\n  PASS  checkout created, offer checkout_pending, R10.00 ZAR';
  end if;

  if v_payment is not null then
    -- 2. The provider confirms payment; the service-role completion finishes it.
    update public.payments set status = 'succeeded', ext_payment_id = 'paystack-harness-' || left(v_payment::text, 8) where id = v_payment;
    begin
      select c.issued_count, c.already_completed into v_issued, v_already
        from public.fn_complete_waitlist_after_payment_webhook(v_payment) c;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    select status into v_status from public.waitlists where id = v_wl;
    select status::text into v_order_status from public.orders where id = v_order;
    if v_err is not null or v_status <> 'fulfilled' or v_order_status <> 'paid' or v_issued <> 1 or v_already then
      v_fail := v_fail + 1;
      v_out := v_out || E'\n  FAIL  completion fulfils the offer: ' || coalesce(v_err, 'waitlist ' || coalesce(v_status, 'null') || ', order ' || coalesce(v_order_status, 'null') || ', issued ' || coalesce(v_issued::text, 'null'));
    else
      v_out := v_out || E'\n  PASS  completion fulfils the offer, order paid, one ticket issued';
    end if;

    -- 3. A replay is idempotent.
    begin
      select c.issued_count, c.already_completed into v_issued, v_already
        from public.fn_complete_waitlist_after_payment_webhook(v_payment) c;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is not null or not coalesce(v_already, false) or v_issued <> 1
       or (select count(*) from public.order_items where order_id = v_order) <> 1 then
      v_fail := v_fail + 1;
      v_out := v_out || E'\n  FAIL  replay is idempotent: ' || coalesce(v_err, 'already ' || coalesce(v_already::text, 'null') || ', issued ' || coalesce(v_issued::text, 'null'));
    else
      v_out := v_out || E'\n  PASS  replay reports already completed, no new ticket';
    end if;
  else
    v_fail := v_fail + 2;
    v_out := v_out || E'\n  FAIL  completion and replay skipped: no checkout was created';
  end if;

  -- 4. The constraint still refuses an unknown status.
  begin update public.waitlists set status = 'bogus' where id = v_wl; v_err := null; exception when check_violation then v_err := sqlerrm; end;
  if v_err is null then v_fail := v_fail + 1; v_out := v_out || E'\n  FAIL  unknown status refused: SUCCEEDED'; else v_out := v_out || E'\n  PASS  unknown status refused'; end if;

  raise notice E'TICK-465 WAITLIST STATUS HARNESS%', v_out;
  if v_fail > 0 then raise exception 'tick465 waitlist status harness: % failure(s)', v_fail; end if;
end $$;
rollback;
