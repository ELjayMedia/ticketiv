-- TICK-546 follow-up: a show with no room left never takes a fan's money,
-- and money that still arrives late is held for refund, not issued over the
-- ticket quota (and so over the venue's licensed capacity, TICK-535).
-- Isolated database only; rolls back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_org uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_venue uuid;
  v_event uuid := gen_random_uuid();
  v_tt uuid := gen_random_uuid();
  v_paying uuid := gen_random_uuid();     -- holds the last seat, then starts MoMo
  v_late uuid := gen_random_uuid();       -- hold lapsed, seat sold, starts paying
  v_resold uuid := gen_random_uuid();     -- bought the seat that v_late lost
  v_slow uuid := gen_random_uuid();       -- prompt sent in time, approved too late
  v_hold timestamptz;
  v_total integer;
  v_status text;
  v_issued integer;
  v_already boolean;
  v_refused boolean;
begin
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_buyer, 'hold-' || v_buyer || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.organizations (id, name, slug, default_currency)
  values (v_org, 'Hold promoter', 'hold-' || v_org, 'SZL');
  v_venue := public.fn_get_or_create_venue('Hold Hall ' || left(v_org::text, 8), 'Mbabane', null, 'Africa/Mbabane', null);
  insert into public.events (id, org_id, venue_id, title, slug, status, visibility, starts_at, ends_at, licensed_capacity)
  values (v_event, v_org, v_venue, 'Hold Night', 'hold-' || v_event, 'draft', 'public', now() + interval '5 days', now() + interval '5 days 4 hours', 2);
  insert into public.ticket_types (id, event_id, name, price_cents, currency, quota, sales_status)
  values (v_tt, v_event, 'GA', 10000, 'SZL', 2, 'on_sale');

  -- ---- 1. Starting a payment keeps the seat held while the fan pays.
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count, hold_expires_at)
  values (v_paying, v_org, v_buyer, 'a@example.test', 0, 'SZL', 'pending', 0, 'online', 1, now() + interval '2 minutes');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_paying, v_tt, 'HLD-' || left(v_paying::text, 8), 'pending');
  insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref)
  values (v_paying, 'momo', 1, 'pending', 'momo-' || v_paying);
  select hold_expires_at into v_hold from public.orders where id = v_paying;
  if v_hold < now() + interval '14 minutes' then
    raise exception 'starting MoMo did not extend the hold: %', v_hold;
  end if;

  -- ---- 2. A lapsed hold whose seat was resold cannot start a payment.
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count, hold_expires_at)
  values (v_late, v_org, v_buyer, 'b@example.test', 0, 'SZL', 'pending', 0, 'online', 1, now() - interval '5 minutes');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_late, v_tt, 'HLD-' || left(v_late::text, 8), 'pending');
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count, hold_expires_at)
  values (v_resold, v_org, v_buyer, 'c@example.test', 0, 'SZL', 'pending', 0, 'online', 1, now() + interval '10 minutes');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_resold, v_tt, 'HLD-' || left(v_resold::text, 8), 'pending');
  -- quota 2: v_paying and v_resold hold both seats.

  v_refused := false;
  begin
    insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref)
    values (v_late, 'momo', 1, 'pending', 'momo-' || v_late);
  exception when others then
    if sqlerrm <> 'sold_out_before_payment' then raise; end if;
    v_refused := true;
  end;
  if not v_refused then
    raise exception 'a payment started for a lapsed hold on a sold-out show';
  end if;
  if exists (select 1 from public.payment_attempts where order_id = v_late) then
    raise exception 'the refused attempt was recorded';
  end if;

  -- A lapsed hold whose seat is still free renews and goes ahead.
  delete from public.order_items where order_id = v_resold;
  delete from public.orders where id = v_resold;
  insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref)
  values (v_late, 'momo', 1, 'pending', 'momo-' || v_late);
  select hold_expires_at into v_hold from public.orders where id = v_late;
  if v_hold <= now() then
    raise exception 'a lapsed hold with a free seat was not renewed';
  end if;

  -- ---- 3. Money that arrives after the payment window, for a seat that is gone.
  -- Close out the earlier orders so the slow order is the only one competing.
  update public.orders set hold_expires_at = now() - interval '1 hour' where id in (v_paying, v_late);
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count, hold_expires_at)
  values (v_slow, v_org, v_buyer, 'd@example.test', 0, 'SZL', 'pending', 0, 'online', 1, now() - interval '30 minutes');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_slow, v_tt, 'HLD-' || left(v_slow::text, 8), 'pending');
  -- The prompt went out 40 minutes ago, so its window has closed.
  insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref, created_at)
  values (v_slow, 'momo', 1, 'pending', 'momo-' || v_slow, now() - interval '40 minutes');
  -- Meanwhile two other fans bought both seats.
  v_resold := gen_random_uuid();
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count, hold_expires_at)
  values (v_resold, v_org, v_buyer, 'e@example.test', 0, 'SZL', 'pending', 0, 'online', 2, now() + interval '10 minutes');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_resold, v_tt, 'HLD-' || left(v_resold::text, 6) || 'A', 'pending'),
         (v_resold, v_tt, 'HLD-' || left(v_resold::text, 6) || 'B', 'pending');

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  select total_cents into v_total from public.orders where id = v_slow;
  select r.already_completed, r.issued_item_count into v_already, v_issued
    from public.fn_complete_order_payment(v_slow, 'momo', 'momo-' || v_slow, v_total, 'SZL', '{"source":"hold_harness"}'::jsonb) r;
  if v_issued <> 0 or v_already then
    raise exception 'a late payment for a sold-out show issued % ticket(s)', v_issued;
  end if;
  select status::text into v_status from public.orders where id = v_slow;
  if v_status <> 'failed' then raise exception 'held order should be closed, is %', v_status; end if;
  if exists (select 1 from public.order_items where order_id = v_slow and status <> 'revoked') then
    raise exception 'held order still has live items';
  end if;
  if not exists (select 1 from public.payment_refund_reviews r join public.payments p on p.id = r.payment_id
                  where r.order_id = v_slow and r.status = 'refund_needed' and p.status = 'succeeded') then
    raise exception 'late payment was not listed for refund';
  end if;
  if exists (select 1 from public.ledger_entries where order_id = v_slow) then
    raise exception 'held payment was credited to the organiser';
  end if;
  if exists (select 1 from public.fn_detect_oversold_ticket_types() where ticket_type_id = v_tt) then
    raise exception 'ticket type went over its quota';
  end if;

  -- A replay of the same payment gives the same answer and adds nothing.
  select r.already_completed, r.issued_item_count into v_already, v_issued
    from public.fn_complete_order_payment(v_slow, 'momo', 'momo-' || v_slow, v_total, 'SZL', '{}'::jsonb) r;
  if not v_already or v_issued <> 0 then raise exception 'replay of a held payment was not idempotent'; end if;
  if (select count(*) from public.payment_refund_reviews where order_id = v_slow) <> 1 then
    raise exception 'replay listed the payment twice';
  end if;

  raise notice 'hold seat while paying: all checks passed';
end;
$$;
rollback;
