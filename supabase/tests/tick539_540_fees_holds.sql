-- TICK-539 minimum per-ticket fee and TICK-540 payout holds, refunds and
-- shortfalls. Isolated release-gate fixture: everything rolls back.
begin;

-- A paid order for p_qty tickets of one type, settled through the real
-- payment completion path (fee + payment_net ledger lines).
create function pg_temp.paid_order(p_org uuid, p_ticket_type uuid, p_qty integer, p_buyer uuid)
returns uuid language plpgsql as $$
declare
  v_order uuid := gen_random_uuid();
  v_total integer;
  v_ref text := 'tick540-' || v_order::text;
  v_claims text := current_setting('request.jwt.claims', true);
begin
  -- Payment completion runs as the service role in production.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count)
  values (v_order, p_org, p_buyer, 'tick540@example.test', 0, 'SZL', 'pending', 0, 'online', p_qty);
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  select v_order, p_ticket_type, 'T540-' || left(v_order::text, 8) || '-' || g, 'pending'
  from generate_series(1, p_qty) g;
  insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref)
  values (v_order, 'paystack', 1, 'pending', v_ref);
  select total_cents into v_total from public.orders where id = v_order;
  perform public.fn_complete_order_payment(v_order, 'paystack', v_ref, v_total, 'SZL', '{"source":"tick540_harness"}'::jsonb);
  -- Outside the 4-day settlement window, so only holds can keep it back.
  update public.ledger_entries set occurred_at = now() - interval '10 days' where order_id = v_order;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return v_order;
end $$;

create function pg_temp.summary(p_org uuid) returns jsonb language sql as $$
  select public.fn_org_finance_summary_unchecked(p_org, null, null)
$$;

create function pg_temp.hold(p_event uuid) returns record language sql as $$
  select h.hold_bps, h.source from app.event_payout_hold(p_event) h
$$;

create function pg_temp.expect(p_ok boolean, p_message text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL %', p_message; end if;
end $$;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_finance uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_org uuid := gen_random_uuid();
  v_org_b uuid := gen_random_uuid();
  v_venue uuid;
  v_venue_b uuid;
  v_e1 uuid := gen_random_uuid();
  v_e2 uuid := gen_random_uuid();
  v_e3 uuid := gen_random_uuid();
  v_e4 uuid := gen_random_uuid();
  v_tt20 uuid := gen_random_uuid();
  v_tt100 uuid := gen_random_uuid();
  v_tt2 uuid := gen_random_uuid();
  v_tt0 uuid := gen_random_uuid();
  v_tt_e2 uuid := gen_random_uuid();
  v_tt_e3 uuid := gen_random_uuid();
  v_tt_e4 uuid := gen_random_uuid();
  v_order uuid;
  v_order_b uuid;
  v_payment uuid;
  v_refund uuid;
  v_check jsonb;
  v_s jsonb;
  v_hold record;
  v_standard uuid;
  v_trusted uuid;
  v_log_count integer;
begin
  -- ── Fixture ─────────────────────────────────────────────────────────────
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_owner, 'owner-' || v_owner || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
         (v_finance, 'fin-' || v_finance || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
         (v_buyer, 'buyer-' || v_buyer || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.admin_users (user_id, role_tier, active)
  values (v_owner, 'super_admin', true), (v_finance, 'finance_admin', true);

  -- Summary and payout RPCs read auth.uid(): act as the owner.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated', 'is_anonymous', false)::text, true);

  insert into public.organizations (id, name, slug, default_currency)
  values (v_org, 'TICK-540 promoter', 'tick540-a-' || v_org, 'SZL'),
         (v_org_b, 'TICK-540 promoter B', 'tick540-b-' || v_org_b, 'SZL');
  v_venue := public.fn_get_or_create_venue('TICK-540 Hall ' || left(v_org::text, 8), 'Mbabane', null, 'Africa/Mbabane', null);
  v_venue_b := public.fn_get_or_create_venue('TICK-540 Arena ' || left(v_org_b::text, 8), 'Manzini', null, 'Africa/Mbabane', null);

  insert into public.events (id, org_id, venue_id, title, slug, status, visibility, starts_at, ends_at)
  values (v_e1, v_org, v_venue, 'Lowveld Jazz Night', 'tick540-e1-' || v_e1, 'draft', 'public', now() + interval '2 days', now() + interval '50 hours'),
         (v_e2, v_org, v_venue, 'Gospel Choir Festival', 'tick540-e2-' || v_e2, 'draft', 'public', now() + interval '9 days', now() + interval '9 days 4 hours'),
         (v_e3, v_org_b, v_venue_b, 'Stand-up Comedy Club', 'tick540-e3-' || v_e3, 'draft', 'public', now() + interval '3 days', now() + interval '3 days 4 hours'),
         (v_e4, v_org_b, v_venue_b, 'Rugby Cup Final Screening', 'tick540-e4-' || v_e4, 'draft', 'public', now() + interval '4 days', now() + interval '4 days 4 hours');
  insert into public.ticket_types (id, event_id, name, price_cents, currency, quota, sales_status)
  values (v_tt20, v_e1, 'E20', 2000, 'SZL', 100, 'on_sale'),
         (v_tt100, v_e1, 'E100', 10000, 'SZL', 100, 'on_sale'),
         (v_tt2, v_e1, 'E2', 200, 'SZL', 100, 'on_sale'),
         (v_tt0, v_e1, 'Free', 0, 'SZL', 100, 'on_sale'),
         (v_tt_e2, v_e2, 'E2 GA', 10000, 'SZL', 100, 'on_sale'),
         (v_tt_e3, v_e3, 'E3 GA', 10000, 'SZL', 100, 'on_sale'),
         (v_tt_e4, v_e4, 'E4 GA', 10000, 'SZL', 100, 'on_sale');
  update public.events set status = 'published' where id in (v_e1, v_e2, v_e3, v_e4);

  -- ── TICK-539: browser roles cannot reach the new surface ────────────────
  perform pg_temp.expect(
    not has_function_privilege('authenticated', 'public.admin_set_platform_fee(integer,integer,integer,uuid)', 'execute')
    and not has_function_privilege('anon', 'public.admin_set_platform_fee(integer,integer,integer,uuid)', 'execute')
    and has_function_privilege('service_role', 'public.admin_set_platform_fee(integer,integer,integer,uuid)', 'execute'),
    'fee writer must be service-role only');
  perform pg_temp.expect(
    to_regprocedure('public.admin_set_platform_fee(integer,integer,uuid)') is null,
    'the three-argument fee writer must be gone');
  perform pg_temp.expect(
    not has_function_privilege('authenticated', 'public.fn_refund_funding_check(uuid,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_set_payout_hold_override(uuid,uuid,uuid,integer,text,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_upsert_promoter_tier(text,text,integer,integer,integer,bigint,boolean,text,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_mark_event_no_show(uuid,text,uuid)', 'execute')
    and not has_table_privilege('authenticated', 'public.payout_hold_overrides', 'select')
    and not has_table_privilege('anon', 'public.promoter_tiers', 'select')
    and not has_table_privilege('service_role', 'public.payout_hold_change_log', 'update')
    and not has_table_privilege('service_role', 'public.payout_hold_overrides', 'insert'),
    'hold surface must be service-role only and write-through-RPC only');

  -- The migration seeded the owner's E2.50 minimum.
  perform pg_temp.expect(
    (select min_per_ticket_cents from public.platform_fee_settings where active) = 250,
    'active fee setting should carry the E2.50 minimum');

  -- Only a super admin may change the fee.
  begin
    perform public.admin_set_platform_fee(500, 0, 250, v_finance);
    raise exception 'finance admin changed the platform fee';
  exception when insufficient_privilege then null;
  end;
  perform public.admin_set_platform_fee(500, 0, 250, v_owner);

  -- 5% with an E2.50 minimum: E20 → E2.50 (5% is E1), E100 → E5, E2 → capped at E2, free → 0.
  v_order := gen_random_uuid();
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count)
  values (v_order, v_org, v_buyer, 'fee@example.test', 0, 'SZL', 'pending', 0, 'online', 4);
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_order, v_tt20, 'FEE-' || left(v_order::text, 8) || '-1', 'pending'),
         (v_order, v_tt100, 'FEE-' || left(v_order::text, 8) || '-2', 'pending'),
         (v_order, v_tt2, 'FEE-' || left(v_order::text, 8) || '-3', 'pending'),
         (v_order, v_tt0, 'FEE-' || left(v_order::text, 8) || '-4', 'pending');
  perform pg_temp.expect(
    (select platform_fee_cents from public.orders where id = v_order) = 250 + 500 + 200 + 0,
    format('expected fee 950, got %s', (select platform_fee_cents from public.orders where id = v_order)));
  perform pg_temp.expect(
    (select (pricing_plan_snapshot->>'platform_min_per_ticket_cents')::integer from public.orders where id = v_order) = 250,
    'order snapshot must carry the minimum');
  perform pg_temp.expect(
    (select organizer_net_cents from public.orders where id = v_order) = 12200 - 950,
    'organizer net = price - fee');
  delete from public.order_items where order_id = v_order;
  delete from public.orders where id = v_order;

  -- An order snapshotted before TICK-539 (no minimum key) prices as before.
  v_order := gen_random_uuid();
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count,
                             pricing_plan_snapshot, fees_paid_by)
  values (v_order, v_org, v_buyer, 'old@example.test', 0, 'SZL', 'pending', 0, 'online', 1,
          jsonb_build_object('source', 'platform_fee_settings', 'platform_percent_bps', 500,
                             'platform_fixed_per_ticket_cents', 0, 'fees_paid_by', 'organizer'), 'organizer');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_order, v_tt20, 'OLD-' || left(v_order::text, 8), 'pending');
  perform pg_temp.expect(
    (select platform_fee_cents from public.orders where id = v_order) = 100,
    format('pre-TICK-539 snapshot must keep 5%% = 100, got %s', (select platform_fee_cents from public.orders where id = v_order)));
  delete from public.order_items where order_id = v_order;
  delete from public.orders where id = v_order;

  -- ── TICK-540: first-time promoter, 100% held until after the show ──────
  v_order := pg_temp.paid_order(v_org, v_tt100, 1, v_buyer);   -- E100, fee E5, net E95
  v_s := pg_temp.summary(v_org);
  perform pg_temp.expect((v_s->>'net_cents')::int = 9500, format('net 9500, got %s', v_s->>'net_cents'));
  perform pg_temp.expect((v_s->>'payout_hold_cents')::int = 9500, format('first-time promoter must be held 100%%: %s', v_s));
  perform pg_temp.expect((v_s->>'available_cents')::int = 0, 'nothing payable before the first show');
  perform pg_temp.expect((v_s->>'available_before_holds_cents')::int = 9500, 'settled balance before holds');
  perform pg_temp.expect((v_s->>'pending_settlement_cents')::int = 0, 'pending settlement keeps its meaning');
  perform pg_temp.expect(jsonb_array_length(v_s->'payout_holds') = 1
    and v_s->'payout_holds'->0->>'source' = 'first_time', 'hold breakdown names first_time');

  insert into public.payout_accounts (org_id, provider, details_encrypted) values (v_org, 'paystack', 'harness-not-a-real-account');
  begin
    perform public.fn_request_payout_unchecked(v_org, 100);
    raise exception 'payout of held funds accepted';
  exception when raise_exception then
    if sqlerrm <> 'funds_held_until_event' then raise; end if;
  end;

  -- Even an owner event override cannot lower a first-timer's hold.
  perform public.admin_set_payout_hold_override(null, v_e1, null, 0, 'trusted local promoter', v_owner);
  select * into v_hold from pg_temp.hold(v_e1) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 10000 and v_hold.source = 'first_time', 'first-time promoters are always 100% held');
  perform public.admin_set_payout_hold_override(null, v_e1, null, null, 'clear test override', v_owner);

  -- Only the owner can override.
  begin
    perform public.admin_set_payout_hold_override(v_org, null, null, 0, 'not the owner', v_finance);
    raise exception 'finance admin overrode a hold';
  exception when insufficient_privilege then null;
  end;

  -- ── After the show: released; promoter now has a track record ──────────
  update public.events set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day' where id = v_e1;
  select * into v_hold from pg_temp.hold(v_e1) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 0 and v_hold.source = 'event_ended', 'hold released after the show');
  v_s := pg_temp.summary(v_org);
  perform pg_temp.expect((v_s->>'available_cents')::int = 9500, format('released after show: %s', v_s));
  perform pg_temp.expect((select completed_events from app.promoter_track_record(v_org)) = 1, 'one completed event');
  perform pg_temp.expect((select tier_key from app.promoter_payout_tier(v_org)) = 'standard', 'one show → standard tier');

  -- Next event: standard tier holds 100% by default.
  v_order_b := pg_temp.paid_order(v_org, v_tt_e2, 1, v_buyer);  -- net 9500 on E2
  select * into v_hold from pg_temp.hold(v_e2) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 10000 and v_hold.source = 'tier', 'standard tier holds 100% by default');
  v_s := pg_temp.summary(v_org);
  perform pg_temp.expect((v_s->>'available_cents')::int = 9500, 'E1 money payable, E2 money held');

  -- Owner lowers the standard tier to 40%.
  perform public.admin_upsert_promoter_tier('standard', 'Standard', 1, 4000, 1, 0, true, 'owner sets standard to 40%', v_owner);
  v_s := pg_temp.summary(v_org);
  perform pg_temp.expect((v_s->>'payout_hold_cents')::int = 3800, format('40%% of 9500 = 3800 held: %s', v_s));
  perform pg_temp.expect((v_s->>'available_cents')::int = 9500 + 9500 - 3800, 'available = net - held');

  -- The first-time tier can never drop below 100%.
  begin
    perform public.admin_upsert_promoter_tier('new', 'New promoter', 0, 5000, 0, 0, true, 'try lowering', v_owner);
    raise exception 'new-promoter tier lowered';
  exception when raise_exception then
    if sqlerrm not like 'The new-promoter tier always holds 100%%%' then raise; end if;
  end;

  -- Promoter hold override (20%) beats the tier; event override (50%) beats both.
  perform public.admin_set_payout_hold_override(v_org, null, null, 2000, 'owner: reliable promoter', v_owner);
  select * into v_hold from pg_temp.hold(v_e2) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 2000 and v_hold.source = 'promoter_override', 'promoter hold override');
  perform public.admin_set_payout_hold_override(null, v_e2, null, 5000, 'owner: big outdoor show', v_owner);
  select * into v_hold from pg_temp.hold(v_e2) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 5000 and v_hold.source = 'event_override', 'event hold override');
  perform public.admin_set_payout_hold_override(null, v_e2, null, null, 'clear event override', v_owner);

  -- Tier override: force 'trusted' (set to 10%).
  select id into v_trusted from public.promoter_tiers where key = 'trusted';
  perform public.admin_upsert_promoter_tier('trusted', 'Trusted', 3, 1000, 10, 0, true, 'owner sets trusted to 10%', v_owner);
  perform public.admin_set_payout_hold_override(v_org, null, v_trusted, null, 'owner: promote to trusted', v_owner);
  select * into v_hold from pg_temp.hold(v_e2) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 1000 and v_hold.source = 'tier_override', 'tier override');

  -- Payout of unheld money works; more than that is refused as held.
  v_s := pg_temp.summary(v_org);
  perform pg_temp.expect((v_s->>'available_cents')::int = 9500 + 9500 - 950, format('10%% held: %s', v_s));
  begin
    perform public.fn_request_payout_unchecked(v_org, 9500 + 9500);
    raise exception 'payout above unheld balance accepted';
  exception when raise_exception then
    if sqlerrm <> 'funds_held_until_event' then raise; end if;
  end;
  perform public.fn_request_payout_unchecked(v_org, 9500 + 9500 - 950);

  -- Every override and tier change is logged with old and new values.
  select count(*) into v_log_count from public.payout_hold_change_log where org_id = v_org or tier_id in (select id from public.promoter_tiers);
  perform pg_temp.expect(v_log_count >= 8, format('expected >= 8 log rows, got %s', v_log_count));
  perform pg_temp.expect(exists (
    select 1 from public.payout_hold_change_log
    where kind = 'event_override' and event_id = v_e2 and actor_id = v_owner
      and old_value->>'hold_bps' = '5000' and new_value is null), 'clearing logs the old value');
  perform pg_temp.expect(exists (
    select 1 from public.payout_hold_change_log
    where kind = 'tier_config' and old_value->>'pre_event_hold_bps' = '10000' and new_value->>'pre_event_hold_bps' = '4000'),
    'tier change logs old and new hold');
  begin
    update public.payout_hold_change_log set reason = 'tampered' where org_id = v_org;
    raise exception 'change log was editable';
  exception when insufficient_privilege then null;
  end;

  -- ── Cancelled event: refunds at face value from held funds; shortfall ──
  -- Promoter B, first event E3: E100 ticket, fee E5, promoter net E95.
  v_order := pg_temp.paid_order(v_org_b, v_tt_e3, 1, v_buyer);
  update public.events set cancelled_at = now(), cancelled_by = v_owner, cancellation_reason = 'harness' where id = v_e3;
  select * into v_hold from pg_temp.hold(v_e3) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 10000 and v_hold.source = 'cancelled', 'cancelled events stay 100% held');

  select id into v_payment from public.payments where order_id = v_order;

  -- Above face value (fee would be refunded): refused.
  insert into public.refunds (payment_id, amount_cents, currency, status) values (v_payment, 10001, 'SZL', 'requested')
  returning id into v_refund;
  begin
    perform public.fn_refund_funding_check(v_refund);
    raise exception 'refund above face value accepted';
  exception when raise_exception then
    if sqlerrm not like 'refund_exceeds_face_value%' then raise; end if;
  end;
  update public.refunds set status = 'cancelled' where id = v_refund;

  -- Face value E100 against E95 held: E5 shortfall, refund blocked and flagged.
  insert into public.refunds (payment_id, amount_cents, currency, status) values (v_payment, 10000, 'SZL', 'requested')
  returning id into v_refund;
  v_check := public.fn_refund_funding_check(v_refund);
  perform pg_temp.expect((v_check->>'ok')::boolean = false, format('shortfall must block: %s', v_check));
  perform pg_temp.expect((v_check->>'covered_from_event_cents')::int = 9500 and (v_check->>'shortfall_cents')::int = 500,
    format('E95 covered from the event, E5 short: %s', v_check));
  perform pg_temp.expect(exists (
    select 1 from public.payout_shortfalls where refund_id = v_refund and status = 'open' and shortfall_cents = 500
      and org_id = v_org_b and event_id = v_e3), 'shortfall flagged for the owner');
  -- Re-checking does not duplicate the flag.
  perform public.fn_refund_funding_check(v_refund);
  perform pg_temp.expect((select count(*) from public.payout_shortfalls where refund_id = v_refund) = 1, 'one shortfall row per refund');

  -- A non-owner cannot release it; the owner can, explicitly.
  v_check := public.fn_refund_funding_check(v_refund, v_finance);
  perform pg_temp.expect((v_check->>'ok')::boolean = false, 'finance admin cannot release a shortfall');
  v_check := public.fn_refund_funding_check(v_refund, v_owner);
  perform pg_temp.expect((v_check->>'ok')::boolean and (v_check->>'owner_released')::boolean, 'owner releases explicitly');
  perform pg_temp.expect((select status from public.payout_shortfalls where refund_id = v_refund) = 'owner_released', 'release recorded');

  -- When the promoter's other money covers it, no shortfall: E4 sale (net E95, held, but still promoter money).
  perform pg_temp.paid_order(v_org_b, v_tt_e4, 1, v_buyer);
  v_check := public.fn_refund_funding_check(v_refund);
  perform pg_temp.expect((v_check->>'ok')::boolean and (v_check->>'shortfall_cents')::int = 0,
    format('promoter''s other balance covers the refund: %s', v_check));
  perform pg_temp.expect((v_check->>'covered_from_event_cents')::int = 9500 and (v_check->>'covered_from_other_cents')::int = 500,
    format('event funds first, then other: %s', v_check));

  -- Processing the refund writes the face-value ledger line; the fee stays with Ticketiv.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.refunds set status = 'processed' where id = v_refund;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  perform pg_temp.expect(
    (select sum(amount_cents) from public.ledger_entries where refund_id = v_refund and type = 'refund') = 10000,
    'refund ledger = face value');
  perform pg_temp.expect(
    (select -sum(amount_cents) from public.ledger_entries where order_id = v_order and type = 'fee') = 500,
    'Ticketiv fee remains on the ledger');
  v_s := pg_temp.summary(v_org_b);
  perform pg_temp.expect((v_s->>'available_cents')::int = 0, format('B''s remaining money stays held for E4: %s', v_s));

  -- ── No-show: owner marks it; treated as cancelled ──────────────────────
  begin
    perform public.admin_mark_event_no_show(v_e2, 'promoter did not show', v_finance);
    raise exception 'finance admin marked a no-show';
  exception when insufficient_privilege then null;
  end;
  perform public.admin_mark_event_no_show(v_e2, 'promoter did not show', v_owner);
  select * into v_hold from pg_temp.hold(v_e2) as (hold_bps integer, source text);
  perform pg_temp.expect(v_hold.hold_bps = 10000 and v_hold.source = 'cancelled', 'no-show held 100%');
  perform pg_temp.expect(exists (select 1 from public.payout_hold_change_log where kind = 'no_show' and event_id = v_e2), 'no-show logged');
end $$;

rollback;
