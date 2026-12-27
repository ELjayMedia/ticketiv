-- TICK-465 regression: paid resale and waitlist checkouts complete, and nobody
-- can make their own offer or listing outside the checked functions.
-- Run against an ISOLATED database only; rolls back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_org uuid; v_venue uuid; v_event uuid; v_type uuid; v_order uuid; v_item uuid;
  v_seller uuid := gen_random_uuid(); v_buyer uuid := gen_random_uuid(); v_tag text := left(gen_random_uuid()::text, 8);
  v_listing uuid; v_waitlist uuid; v_resale record; v_offer record; v_done record; v_code text; v_err text;
begin
  insert into auth.users (id, email, aud, role, instance_id) values
    (v_seller, 'seller-' || v_tag || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
    (v_buyer, 'buyer-' || v_tag || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.organizations (name, slug) values ('T465 ' || v_tag, 't465-' || v_tag) returning id into v_org;
  insert into public.venues (name, slug, city) values ('T465 Hall ' || v_tag, 't465-hall-' || v_tag, 'Mbabane') returning id into v_venue;
  insert into public.events (org_id, venue_id, title, slug, status, visibility, starts_at, resale_cap_bps)
  values (v_org, v_venue, 'T465 ' || v_tag, 't465-' || v_tag, 'published', 'unlisted', now() + interval '7 days', 12000) returning id into v_event;
  insert into public.ticket_types (event_id, name, price_cents, quota, currency) values (v_event, 'GA', 1000, 5, 'ZAR') returning id into v_type;
  insert into public.orders (org_id, buyer_id, total_cents, currency, status, subtotal_cents, channel, item_count)
  values (v_org, v_seller, 1000, 'ZAR', 'paid', 1000, 'online', 1) returning id into v_order;
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status, current_owner_id)
  values (v_order, v_type, 'T465-' || upper(v_tag), 'issued', v_seller) returning id, ticket_code into v_item, v_code;

  -- Resale: list, buy, pay, complete.
  perform set_config('request.jwt.claims', json_build_object('sub', v_seller, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  execute 'set local role authenticated';
  begin
    insert into public.resale_listings (order_item_id, seller_id, org_id, price_cents, currency, status)
    values (v_item, v_seller, v_org, 999999, 'ZAR', 'active');
    v_err := null;
  exception when insufficient_privilege then v_err := sqlerrm; end;
  if v_err is null then raise exception 'FAIL a seller can insert a listing directly'; end if;
  select listing_id into v_listing from public.fn_publish_resale_listing(v_item, 1200, 24);
  begin
    update public.resale_listings set price_cents = 999999 where id = v_listing;
    v_err := null;
  exception when insufficient_privilege then v_err := sqlerrm; end;
  if v_err is null then raise exception 'FAIL a seller can reprice a listing directly'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_buyer, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  select * into v_resale from public.fn_create_resale_checkout_order(v_listing);
  if v_resale.total_cents <> 1260 then raise exception 'FAIL resale total % (expected 1260)', v_resale.total_cents; end if;
  execute 'reset role';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.payments set status = 'succeeded', ext_payment_id = 'resale-' || v_tag where id = v_resale.payment_id;
  select * into v_done from public.fn_complete_resale_after_payment_webhook(v_resale.payment_id);
  if v_done.already_completed then raise exception 'FAIL first resale completion reported as a repeat'; end if;
  if (select status from public.resale_listings where id = v_listing) <> 'sold' then raise exception 'FAIL listing not sold'; end if;
  if not exists (select 1 from public.order_items where id = v_item and order_id = v_resale.order_id and current_owner_id = v_buyer and ticket_code <> v_code)
  then raise exception 'FAIL ticket not reissued to the buyer'; end if;
  if (select status::text from public.orders where id = v_resale.order_id) <> 'paid' then raise exception 'FAIL resale order not paid'; end if;
  select * into v_done from public.fn_complete_resale_after_payment_webhook(v_resale.payment_id);
  if not v_done.already_completed then raise exception 'FAIL resale completion is not idempotent'; end if;

  -- A ticket that was already resold still cannot be listed again.
  begin
    insert into public.resale_listings (order_item_id, seller_id, org_id, price_cents, currency, status)
    values (v_item, v_buyer, v_org, 1000, 'ZAR', 'active');
    v_err := null;
  exception when others then v_err := sqlerrm; end;
  if coalesce(v_err, '') !~ 'active transfer' then raise exception 'FAIL guard no longer checks open listings: %', v_err; end if;

  -- Waitlist: a buyer cannot offer themselves a seat, but may cancel.
  insert into public.waitlists (event_id, ticket_type_id, user_id, email) values (v_event, v_type, v_buyer, 'buyer-' || v_tag || '@example.test') returning id into v_waitlist;
  perform set_config('request.jwt.claims', json_build_object('sub', v_buyer, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  execute 'set local role authenticated';
  begin
    update public.waitlists set status = 'offered', offer_expires_at = now() + interval '1 hour' where id = v_waitlist;
    v_err := null;
  exception when insufficient_privilege then v_err := sqlerrm; end;
  if v_err is null then raise exception 'FAIL a buyer can offer themselves a waitlist seat'; end if;
  update public.waitlists set status = 'cancelled' where id = v_waitlist;
  execute 'reset role';
  if (select status from public.waitlists where id = v_waitlist) <> 'cancelled' then raise exception 'FAIL a buyer cannot cancel their waitlist entry'; end if;

  -- Waitlist: offer, checkout, pay, complete.
  update public.waitlists set status = 'offered', offer_expires_at = now() + interval '30 minutes' where id = v_waitlist;
  execute 'set local role authenticated';
  select * into v_offer from public.fn_create_waitlist_checkout_order(v_waitlist);
  execute 'reset role';
  if v_offer.total_cents <> 1000 then raise exception 'FAIL waitlist total % (expected 1000)', v_offer.total_cents; end if;
  if (select status from public.waitlists where id = v_waitlist) <> 'checkout_pending' then raise exception 'FAIL waitlist not in checkout'; end if;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.payments set status = 'succeeded', ext_payment_id = 'waitlist-' || v_tag where id = v_offer.payment_id;
  select * into v_done from public.fn_complete_waitlist_after_payment_webhook(v_offer.payment_id);
  if v_done.already_completed or v_done.issued_count <> 1 then raise exception 'FAIL waitlist completion: %', v_done; end if;
  if (select status from public.waitlists where id = v_waitlist) <> 'fulfilled' then raise exception 'FAIL waitlist not fulfilled'; end if;
  select * into v_done from public.fn_complete_waitlist_after_payment_webhook(v_offer.payment_id);
  if not v_done.already_completed or v_done.issued_count <> 1 then raise exception 'FAIL waitlist completion is not idempotent: %', v_done; end if;

  raise notice 'TICK-465 special checkout harness: all passed';
end $$;
rollback;
