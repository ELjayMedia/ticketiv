-- The stale-checkout sweep must not close an order whose MoMo or DeltaPay
-- payment is still being approved (those providers only write a payment
-- attempt until the money arrives), and it must work when pg_cron runs it
-- with no JWT. Isolated database only; rolls back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_org uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_venue uuid;
  v_event uuid := gen_random_uuid();
  v_tt uuid := gen_random_uuid();
  v_in_flight uuid := gen_random_uuid();
  v_abandoned uuid := gen_random_uuid();
  v_stale_attempt uuid := gen_random_uuid();
  v_total integer;
  v_status text;
begin
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_buyer, 'inflight-' || v_buyer || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.organizations (id, name, slug, default_currency)
  values (v_org, 'In-flight promoter', 'inflight-' || v_org, 'SZL');
  v_venue := public.fn_get_or_create_venue('In-flight Hall ' || left(v_org::text, 8), 'Mbabane', null, 'Africa/Mbabane', null);
  insert into public.events (id, org_id, venue_id, title, slug, status, visibility, starts_at, ends_at)
  values (v_event, v_org, v_venue, 'In-flight Night', 'inflight-' || v_event, 'draft', 'public', now() + interval '5 days', now() + interval '5 days 4 hours');
  insert into public.ticket_types (id, event_id, name, price_cents, currency, quota, sales_status)
  values (v_tt, v_event, 'GA', 10000, 'SZL', 100, 'on_sale');

  -- Three orders whose checkout hold ran out an hour ago.
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count, hold_expires_at)
  values (v_in_flight, v_org, v_buyer, 'a@example.test', 0, 'SZL', 'pending', 0, 'online', 1, now() - interval '1 hour'),
         (v_abandoned, v_org, v_buyer, 'b@example.test', 0, 'SZL', 'pending', 0, 'online', 1, now() - interval '1 hour'),
         (v_stale_attempt, v_org, v_buyer, 'c@example.test', 0, 'SZL', 'pending', 0, 'online', 1, now() - interval '1 hour');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_in_flight, v_tt, 'INF-' || left(v_in_flight::text, 8), 'pending'),
         (v_abandoned, v_tt, 'INF-' || left(v_abandoned::text, 8), 'pending'),
         (v_stale_attempt, v_tt, 'INF-' || left(v_stale_attempt::text, 8), 'pending');

  -- 1: a MoMo prompt sent 40 minutes ago, still waiting for the buyer.
  insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref, created_at)
  values (v_in_flight, 'momo', 1, 'pending', 'momo-' || v_in_flight, now() - interval '40 minutes');
  -- 2: no payment was ever started.
  -- 3: a MoMo prompt from two days ago that nobody answered.
  insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref, created_at)
  values (v_stale_attempt, 'momo', 1, 'pending', 'momo-' || v_stale_attempt, now() - interval '2 days');

  -- pg_cron calls the sweep as postgres with no JWT at all; so does this.
  perform set_config('request.jwt.claims', '', true);
  perform public.fn_expire_stale_checkout_holds();
  if coalesce(current_setting('request.jwt.claims', true), '') <> '' then
    raise exception 'the sweep left service_role claims behind';
  end if;

  select status::text into v_status from public.orders where id = v_in_flight;
  if v_status <> 'pending' then raise exception 'in-flight MoMo order was closed: %', v_status; end if;
  select status::text into v_status from public.orders where id = v_abandoned;
  if v_status <> 'failed' then raise exception 'abandoned order should be closed, is %', v_status; end if;
  select status::text into v_status from public.orders where id = v_stale_attempt;
  if v_status <> 'failed' then raise exception 'order with a 2-day-old attempt should be closed, is %', v_status; end if;
  if exists (select 1 from public.order_items where order_id = v_in_flight and status <> 'pending') then
    raise exception 'in-flight order items were revoked';
  end if;
  if exists (select 1 from public.order_items where order_id = v_abandoned and status <> 'revoked') then
    raise exception 'abandoned order items were not revoked';
  end if;

  -- The late approval now settles and issues the ticket.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  select total_cents into v_total from public.orders where id = v_in_flight;
  perform public.fn_complete_order_payment(v_in_flight, 'momo', 'momo-' || v_in_flight, v_total, 'SZL', '{"source":"inflight_harness"}'::jsonb);
  select status::text into v_status from public.orders where id = v_in_flight;
  if v_status <> 'paid' then raise exception 'late MoMo approval did not settle: %', v_status; end if;
  if not exists (select 1 from public.order_items where order_id = v_in_flight and status = 'issued') then
    raise exception 'late MoMo approval did not issue the ticket';
  end if;

  raise notice 'payment in flight: all checks passed';
end;
$$;
rollback;
