-- TICK-540 owner answers (20261222120000): tiers 100/60/30, refunds drawing on
-- other events' money, overrides beating the first-timer rule (see
-- tick539_540_fees_holds.sql), per-organiser settlement wait, bulk refund of a
-- cancelled event, and fee gaps owed by the promoter. Plus 20261223100000: the
-- settlement wait counts from the end of the show, whatever the tier.
-- Isolated release-gate fixture: everything rolls back.
begin;

create function pg_temp.expect(p_ok boolean, p_message text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL %', p_message; end if;
end $$;

create function pg_temp.as_owner(p_owner uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', p_owner, 'role', 'authenticated', 'is_anonymous', false)::text, true)::text::void
$$;

-- A published event at its own venue (no duplicate-guard clashes), with one E100 ticket type.
create function pg_temp.event_with_ticket(p_org uuid, p_title text, out event_id uuid, out ticket_type_id uuid)
language plpgsql as $$
declare
  v_venue uuid := public.fn_get_or_create_venue('Hall ' || p_title || ' ' || left(gen_random_uuid()::text, 8),
                                                 'Mbabane', null, 'Africa/Mbabane', null);
begin
  event_id := gen_random_uuid();
  ticket_type_id := gen_random_uuid();
  insert into public.events (id, org_id, venue_id, title, slug, status, visibility, starts_at, ends_at)
  values (event_id, p_org, v_venue, p_title, 'tick540b-' || event_id, 'draft', 'public',
          now() + interval '5 days', now() + interval '5 days 4 hours');
  insert into public.ticket_types (id, event_id, name, price_cents, currency, quota, sales_status)
  values (ticket_type_id, event_id, 'GA', 10000, 'SZL', 1000, 'on_sale');
  update public.events set status = 'published' where id = event_id;
end $$;

-- A paid E100 order (fee E5, promoter net E95) settled p_age ago.
create function pg_temp.paid_order(p_org uuid, p_ticket_type uuid, p_buyer uuid, p_age interval default interval '10 days')
returns uuid language plpgsql as $$
declare
  v_order uuid := gen_random_uuid();
  v_total integer;
  v_ref text := 'tick540b-' || v_order::text;
  v_claims text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into public.orders (id, org_id, buyer_id, buyer_email, total_cents, currency, status, subtotal_cents, channel, item_count)
  values (v_order, p_org, p_buyer, 'tick540b@example.test', 0, 'SZL', 'pending', 0, 'online', 1);
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_order, p_ticket_type, 'T540B-' || left(v_order::text, 8), 'pending');
  insert into public.payment_attempts (order_id, provider, attempt_no, status, ext_ref)
  values (v_order, 'paystack', 1, 'pending', v_ref);
  select total_cents into v_total from public.orders where id = v_order;
  perform public.fn_complete_order_payment(v_order, 'paystack', v_ref, v_total, 'SZL', '{"source":"tick540b"}'::jsonb);
  update public.ledger_entries set occurred_at = now() - p_age where order_id = v_order;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return v_order;
end $$;

-- Move a show into the past: by default long enough ago that the 4-day wait is over.
create function pg_temp.end_event(p_event uuid, p_ago interval default interval '10 days') returns void language sql as $$
  update public.events set starts_at = now() - p_ago - interval '4 hours', ends_at = now() - p_ago where id = p_event
$$;

-- What initiateRefund does with a requested refund: check funding, and only
-- if it passes, move it to processing (the provider adapter's first step).
create function pg_temp.dispatch(p_refund uuid) returns jsonb language plpgsql as $$
declare v_check jsonb;
begin
  v_check := public.fn_refund_funding_check(p_refund);
  if (v_check->>'ok')::boolean then
    update public.refunds set status = 'processing' where id = p_refund;
  end if;
  return v_check;
end $$;

create function pg_temp.process(p_refund uuid) returns void language plpgsql as $$
declare v_claims text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.refunds set status = 'processed' where id = p_refund;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
end $$;

create function pg_temp.refund_for(p_order uuid, p_amount integer) returns uuid language sql as $$
  insert into public.refunds (payment_id, amount_cents, currency, status)
  select p.id, p_amount, 'SZL', 'requested' from public.payments p where p.order_id = p_order
  returning id
$$;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_finance uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_c uuid := gen_random_uuid();   -- promoter with a track record
  v_d uuid := gen_random_uuid();   -- settlement-wait promoter
  v_e uuid := gen_random_uuid();   -- bulk refund promoter
  v_g uuid := gen_random_uuid();   -- fee-gap promoter
  v_ev record;
  v_cancel record;
  v_next record;
  v_o1 uuid;
  v_o2 uuid;
  v_r1 uuid;
  v_r2 uuid;
  v_check jsonb;
  v_s jsonb;
  v_prep jsonb;
  v_id uuid;
  v_ok integer;
  v_blocked integer;
  i integer;
begin
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_owner, 'o-' || v_owner || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
         (v_finance, 'f-' || v_finance || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'),
         (v_buyer, 'b-' || v_buyer || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.admin_users (user_id, role_tier, active) values (v_owner, 'super_admin', true), (v_finance, 'finance_admin', true);
  perform pg_temp.as_owner(v_owner);
  perform public.admin_set_platform_fee(500, 0, 250, v_owner);   -- 5%, min E2.50: E100 → E5 fee

  insert into public.organizations (id, name, slug, default_currency)
  select id, 'TICK-540b ' || n, 'tick540b-' || id, 'SZL'
  from (values (v_c, 'C'), (v_d, 'D'), (v_e, 'E'), (v_g, 'G')) as t(id, n);
  insert into public.payout_accounts (org_id, provider, details_encrypted)
  select id, 'paystack', 'harness-not-a-real-account' from (values (v_c), (v_d), (v_e), (v_g)) as t(id);

  -- ── 1. Tiers: new 100% · middle 60% after 3 shows · top 30% after 10 ──
  perform pg_temp.expect((select pre_event_hold_bps = 10000 and min_completed_events = 0 and active from public.promoter_tiers where key = 'new'), 'new tier 100%');
  perform pg_temp.expect((select not active from public.promoter_tiers where key = 'standard'), 'standard tier retired');
  perform pg_temp.expect((select pre_event_hold_bps = 6000 and min_completed_events = 3 and active from public.promoter_tiers where key = 'established'), 'middle tier 60% @3');
  perform pg_temp.expect((select pre_event_hold_bps = 3000 and min_completed_events = 10 and active from public.promoter_tiers where key = 'trusted'), 'top tier 30% @10');

  for i in 1..2 loop
    select * into v_ev from pg_temp.event_with_ticket(v_c, 'C past show ' || i);
    perform pg_temp.paid_order(v_c, v_ev.ticket_type_id, v_buyer);
    perform pg_temp.end_event(v_ev.event_id);
  end loop;
  perform pg_temp.expect((select tier_key from app.promoter_payout_tier(v_c)) = 'new', '2 shows → still the 100% tier');
  select * into v_ev from pg_temp.event_with_ticket(v_c, 'C past show 3');
  perform pg_temp.paid_order(v_c, v_ev.ticket_type_id, v_buyer);
  perform pg_temp.end_event(v_ev.event_id);
  perform pg_temp.expect((select tier_key from app.promoter_payout_tier(v_c)) = 'established', '3 shows → middle tier');

  -- Upcoming show with two E100 orders: 60% of E190 = E114 held.
  select * into v_cancel from pg_temp.event_with_ticket(v_c, 'C cancelled show');
  v_o1 := pg_temp.paid_order(v_c, v_cancel.ticket_type_id, v_buyer);
  v_o2 := pg_temp.paid_order(v_c, v_cancel.ticket_type_id, v_buyer);
  perform pg_temp.expect((select hold_bps from app.event_payout_hold(v_cancel.event_id)) = 6000, 'middle tier is 60%');
  -- 20261223100000: the tier no longer releases anything before the show.
  v_s := public.fn_org_finance_summary_unchecked(v_c, null, null);
  perform pg_temp.expect((v_s->>'payout_hold_cents')::int = 19000 and (v_s->>'available_cents')::int = 28500,
    format('3 past shows payable, the upcoming show fully held: %s', v_s));
  perform public.fn_request_payout_unchecked(v_c, 28500);
  update public.payouts set status = 'paid', paid_at = now() where org_id = v_c;

  -- The top tier at 10 shows (the 7 extra shows are only for this check).
  for i in 4..10 loop
    select * into v_ev from pg_temp.event_with_ticket(v_c, 'C extra show ' || i);
    perform pg_temp.paid_order(v_c, v_ev.ticket_type_id, v_buyer);
    perform pg_temp.end_event(v_ev.event_id);
  end loop;
  perform pg_temp.expect((select tier_key from app.promoter_payout_tier(v_c)) = 'trusted', '10 shows → top tier');
  perform pg_temp.expect((select hold_bps from app.event_payout_hold(v_cancel.event_id)) = 3000, 'top tier holds 30%');
  -- Hand the 7 extra shows' money back out so only the cancelled show's money is left.
  perform public.fn_request_payout_unchecked(v_c, 7 * 9500);
  update public.payouts set status = 'paid', paid_at = now() where org_id = v_c and status = 'requested';

  -- Tiers stay editable by the owner, never by anyone else.
  begin
    perform public.admin_upsert_promoter_tier('established', 'Middle tier', 2, 5000, 3, 0, true, 'not the owner', v_finance);
    raise exception 'finance admin edited a tier';
  exception when insufficient_privilege then null;
  end;
  perform public.admin_upsert_promoter_tier('established', 'Middle tier', 2, 5500, 3, 0, true, 'owner tweak', v_owner);
  perform pg_temp.expect((select pre_event_hold_bps from public.promoter_tiers where key = 'established') = 5500, 'owner edits a tier');
  perform public.admin_upsert_promoter_tier('established', 'Middle tier', 2, 6000, 3, 0, true, 'back to 60%', v_owner);

  -- ── 2. Cancelled event: refund path; then other events' unpaid money ──
  update public.events set cancelled_at = now(), cancelled_by = v_owner, cancellation_reason = 'harness' where id = v_cancel.event_id;
  -- Even once its date and the wait are long past, a cancelled event never becomes payable.
  perform pg_temp.end_event(v_cancel.event_id, interval '20 days');
  v_s := public.fn_org_finance_summary_unchecked(v_c, null, null);
  perform pg_temp.expect((v_s->>'available_cents')::int = 0 and (v_s->>'payout_hold_cents')::int = 19000
    and exists (select 1 from jsonb_array_elements(v_s->'payout_holds') h where h->>'source' = 'cancelled' and h->>'releases_at' is null),
    format('cancelled event stays held for refunds: %s', v_s));
  -- Its held money covers both full refunds (E95 each + E5 fee gap each).
  v_r1 := pg_temp.refund_for(v_o1, 10000);
  v_check := pg_temp.dispatch(v_r1);
  perform pg_temp.expect((v_check->>'ok')::boolean and (v_check->>'covered_cents')::int = 9500 and (v_check->>'fee_gap_cents')::int = 500,
    format('first refund covered (E95 + E5 fee gap): %s', v_check));
  v_r2 := pg_temp.refund_for(v_o2, 10000);
  v_check := pg_temp.dispatch(v_r2);
  perform pg_temp.expect((v_check->>'ok')::boolean and (v_check->>'shortfall_cents')::int = 0, format('second refund covered: %s', v_check));
  perform pg_temp.process(v_r1);
  perform pg_temp.process(v_r2);

  -- A show that took place and was paid out, then marked a no-show by the owner:
  -- its money is gone, so its refund is short. Not sent, flagged.
  select * into v_ev from pg_temp.event_with_ticket(v_c, 'C no-show');
  v_o1 := pg_temp.paid_order(v_c, v_ev.ticket_type_id, v_buyer, interval '20 days');
  perform pg_temp.end_event(v_ev.event_id);
  perform public.fn_request_payout_unchecked(v_c, 9500 - 1000);   -- E10 of fee gaps owed comes off
  update public.payouts set status = 'paid', paid_at = now() where org_id = v_c and status = 'requested';
  perform public.admin_mark_event_no_show(v_ev.event_id, 'artist never arrived', v_owner);
  v_r2 := pg_temp.refund_for(v_o1, 10000);
  v_check := pg_temp.dispatch(v_r2);
  perform pg_temp.expect(not (v_check->>'ok')::boolean and (v_check->>'shortfall_cents')::int = 9500,
    format('no-show refund short by E95: %s', v_check));
  perform pg_temp.expect((select status from public.refunds where id = v_r2) = 'requested', 'blocked refund not sent');
  perform pg_temp.expect(exists (select 1 from public.payout_shortfalls where refund_id = v_r2 and status = 'open' and shortfall_cents = 9500), 'shortfall listed');
  perform pg_temp.expect(not exists (select 1 from public.promoter_fee_debts where refund_id = v_r2), 'no fee gap owed for an unsent refund');
  v_check := public.fn_refund_funding_check(v_r2, v_finance);
  perform pg_temp.expect(not (v_check->>'ok')::boolean, 'finance admin cannot release a shortfall');
  -- The promoter's next show sells (two tickets, not yet payable): that unpaid money covers the refund.
  select * into v_next from pg_temp.event_with_ticket(v_c, 'C next show');
  perform pg_temp.paid_order(v_c, v_next.ticket_type_id, v_buyer);
  perform pg_temp.paid_order(v_c, v_next.ticket_type_id, v_buyer);
  v_check := pg_temp.dispatch(v_r2);
  perform pg_temp.expect((v_check->>'ok')::boolean and (v_check->>'shortfall_cents')::int = 0
    and (v_check->>'covered_cents')::int = 9500 and (v_check->>'promoter_funds_cents')::int = 19000,
    format('other events'' unpaid money covers it: %s', v_check));
  perform pg_temp.expect(
    (v_check->>'covered_from_event_cents')::int + (v_check->>'covered_from_other_cents')::int = (v_check->>'covered_cents')::int,
    format('cover split adds up: %s', v_check));
  perform pg_temp.expect((select status from public.payout_shortfalls where refund_id = v_r2) = 'recovered', 'shortfall closed once covered');

  -- ── 4. Settlement wait counts from the end of the show (20261223100000) ─
  -- Since 20261227220000 (TICK-564 / TICK-556, 27 Dec 2026) there is no wait
  -- by default: a show's money is payable once the show has ended. The
  -- owner's per-organiser override can still put a wait back.
  -- A sale 30 days before a show that is still 5 days away.
  select * into v_ev from pg_temp.event_with_ticket(v_d, 'D show');
  perform pg_temp.paid_order(v_d, v_ev.ticket_type_id, v_buyer, interval '30 days');
  v_s := public.fn_org_finance_summary_unchecked(v_d, null, null);
  perform pg_temp.expect((v_s->>'available_cents')::int = 0 and (v_s->>'payout_hold_cents')::int = 9500
    and (v_s->>'settlement_basis') = 'event_end'
    and (v_s->>'next_payable_at')::timestamptz = (select ends_at from public.events where id = v_ev.event_id),
    format('long-before-show sale payable once the show has ended: %s', v_s));
  begin
    perform public.fn_request_payout_unchecked(v_d, 9500);
    raise exception 'pre-show payout accepted';
  exception when raise_exception then
    if sqlerrm <> 'funds_held_until_event' then raise; end if;
  end;
  -- Show ended 3 days ago: no wait by default, so it is payable now.
  perform pg_temp.end_event(v_ev.event_id, interval '3 days');
  v_s := public.fn_org_finance_summary_unchecked(v_d, null, null);
  perform pg_temp.expect((v_s->>'settlement_hold_days')::int = 0 and (v_s->>'available_cents')::int = 9500
    and (v_s->>'pending_settlement_cents')::int = 0 and (v_s->>'payout_hold_cents')::int = 0,
    format('3 days after the show: payable, no wait by default: %s', v_s));
  -- Owner override: only the owner may change it.
  begin
    perform public.admin_set_settlement_wait_override(v_d, 1, 'not the owner', v_finance);
    raise exception 'finance admin changed the settlement wait';
  exception when insufficient_privilege then null;
  end;
  -- The owner puts a 4-day wait back for this promoter: 3 days after the show it waits.
  perform pg_temp.expect(public.admin_set_settlement_wait_override(v_d, 4, 'extra caution', v_owner) = 4, '4-day override set');
  v_s := public.fn_org_finance_summary_unchecked(v_d, null, null);
  perform pg_temp.expect((v_s->>'settlement_hold_days')::int = 4 and (v_s->>'available_cents')::int = 0
    and (v_s->>'pending_settlement_cents')::int = 9500 and (v_s->>'payout_hold_cents')::int = 0,
    format('3 days after the show with a 4-day override: waiting: %s', v_s));
  begin
    perform public.fn_request_payout_unchecked(v_d, 9500);
    raise exception 'payout inside the wait accepted';
  exception when raise_exception then
    if sqlerrm <> 'funds_pending_settlement' then raise; end if;
  end;
  -- A 1-day wait after the show makes it payable now.
  perform pg_temp.expect(public.admin_set_settlement_wait_override(v_d, 1, 'trusted, fast settlement', v_owner) = 1, 'override set');
  v_s := public.fn_org_finance_summary_unchecked(v_d, null, null);
  perform pg_temp.expect((v_s->>'settlement_hold_days')::int = 1 and (v_s->>'available_cents')::int = 9500, format('1-day wait releases it: %s', v_s));
  -- A 10-day wait moves the date to 10 days after the show.
  perform public.admin_set_settlement_wait_override(v_d, 10, 'dispute risk', v_owner);
  v_s := public.fn_org_finance_summary_unchecked(v_d, null, null);
  perform pg_temp.expect((v_s->>'available_cents')::int = 0 and (v_s->>'pending_settlement_cents')::int = 9500
    and (v_s->>'next_payable_at')::timestamptz = (select ends_at + interval '10 days' from public.events where id = v_ev.event_id),
    format('10-day wait: payable 10 days after the show: %s', v_s));
  -- The super-admin payout queue reads the same figures.
  perform pg_temp.expect(
    (public.admin_payout_settlement_overview(array[v_d])->v_d::text->>'settlement_wait_cents')::int = 9500
    and (public.admin_payout_settlement_overview(array[v_d])->v_d::text->>'available_cents')::int = 0,
    'queue overview matches the organiser summary');
  perform public.admin_set_settlement_wait_override(v_d, null, 'back to default', v_owner);
  v_s := public.fn_org_finance_summary_unchecked(v_d, null, null);
  perform pg_temp.expect((v_s->>'settlement_hold_days')::int = 0 and (v_s->>'available_cents')::int = 9500,
    format('cleared back to no wait: %s', v_s));
  perform pg_temp.expect((select count(*) from public.payout_hold_change_log where kind = 'settlement_override' and org_id = v_d) = 4, 'four changes logged');
  perform pg_temp.expect(exists (
    select 1 from public.payout_hold_change_log where kind = 'settlement_override' and org_id = v_d and actor_id = v_owner
      and old_value->>'settlement_hold_days' = '1' and new_value->>'settlement_hold_days' = '10' and reason = 'dispute risk'),
    'log has who, old, new and reason');

  -- TICK-350: each payout snapshots the E35 payout fee; the organiser receives the rest.
  v_s := public.fn_org_finance_summary_unchecked(v_d, null, null);
  begin
    perform public.fn_request_payout_unchecked(v_d, 3500);
    raise exception 'payout not more than the fee accepted';
  exception when raise_exception then
    if sqlerrm <> 'amount_below_payout_fee' then raise; end if;
  end;
  perform public.fn_request_payout_unchecked(v_d, 9500);
  perform pg_temp.expect((select payout_fee_cents = 3500 and net_amount_cents = 6000 and amount_cents = 9500
      from public.payouts where org_id = v_d and status = 'requested'),
    'payout keeps E35 and sends E60 of E95');
  perform pg_temp.expect((public.fn_org_finance_summary_unchecked(v_d, null, null)->>'available_cents')::int = 0,
    'the whole amount requested leaves the payable balance');
  update public.payouts set status = 'cancelled' where org_id = v_d and status = 'requested';

  -- ── 5. Bulk refund of a cancelled event ───────────────────────────────
  -- Promoter E's festival took place and was paid out after the wait; the
  -- owner then marks it a no-show: no promoter money is left.
  select * into v_ev from pg_temp.event_with_ticket(v_e, 'E festival');
  for i in 1..3 loop perform pg_temp.paid_order(v_e, v_ev.ticket_type_id, v_buyer, interval '20 days'); end loop;
  v_o1 := pg_temp.paid_order(v_e, v_ev.ticket_type_id, v_buyer, interval '20 days');
  perform pg_temp.end_event(v_ev.event_id);
  perform public.fn_request_payout_unchecked(v_e, 4 * 9500);
  update public.payouts set status = 'paid', paid_at = now() where org_id = v_e;
  perform pg_temp.refund_for(v_o1, 1000);   -- an organiser refund already waiting: bulk leaves it alone

  begin
    perform public.admin_prepare_event_bulk_refunds(v_ev.event_id, 'not cancelled yet', v_owner);
    raise exception 'bulk refund of a live event accepted';
  exception when raise_exception then
    if sqlerrm not like 'Only a cancelled%' then raise; end if;
  end;
  perform public.admin_mark_event_no_show(v_ev.event_id, 'festival did not happen', v_owner);
  begin
    perform public.admin_prepare_event_bulk_refunds(v_ev.event_id, 'not the owner', v_finance);
    raise exception 'finance admin ran a bulk refund';
  exception when insufficient_privilege then null;
  end;

  v_prep := public.admin_prepare_event_bulk_refunds(v_ev.event_id, 'festival cancelled', v_owner);
  perform pg_temp.expect((v_prep->>'created')::int = 3 and (v_prep->>'skipped')::int = 1 and (v_prep->>'amount_cents')::int = 30000,
    format('3 face-value refunds prepared, 1 skipped: %s', v_prep));
  perform pg_temp.expect((select bool_and(amount_cents = 10000 and provider_payload->>'source' = 'bulk_cancelled_event'
                                          and jsonb_array_length(provider_payload->'items') = 1)
                          from public.refunds where id in (select jsonb_array_elements_text(v_prep->'refund_ids')::uuid)),
    'full ticket price per order, per-ticket line');
  v_ok := 0; v_blocked := 0;
  for v_id in select jsonb_array_elements_text(v_prep->'refund_ids')::uuid loop
    v_check := pg_temp.dispatch(v_id);
    if (v_check->>'ok')::boolean then v_ok := v_ok + 1; else v_blocked := v_blocked + 1; end if;
  end loop;
  perform pg_temp.expect(v_ok = 0 and v_blocked = 3, format('none sent when promoter money is gone (%s sent)', v_ok));
  perform pg_temp.expect((select count(*) from public.payout_shortfalls where org_id = v_e and event_id = v_ev.event_id and status = 'open') = 3,
    'three shortfalls listed for the owner');
  perform pg_temp.expect((select count(*) from public.refunds r join public.payments p on p.id = r.payment_id join public.orders o on o.id = p.order_id
                          where o.org_id = v_e and r.status <> 'requested') = 0, 'nothing sent');
  -- Running it again resumes the same refunds; nothing is duplicated.
  v_prep := public.admin_prepare_event_bulk_refunds(v_ev.event_id, 'retry', v_owner);
  perform pg_temp.expect((v_prep->>'created')::int = 0 and (v_prep->>'resumed')::int = 3, format('rerun resumes: %s', v_prep));
  perform pg_temp.expect((select count(*) from public.payout_hold_change_log where kind = 'bulk_refund' and event_id = v_ev.event_id) = 2, 'each run logged');

  -- ── 6. Fee gap owed, and taken from the next payout ───────────────────
  select * into v_ev from pg_temp.event_with_ticket(v_g, 'G gig');
  v_o1 := pg_temp.paid_order(v_g, v_ev.ticket_type_id, v_buyer);
  update public.events set cancelled_at = now(), cancelled_by = v_owner, cancellation_reason = 'harness' where id = v_ev.event_id;
  v_prep := public.admin_prepare_event_bulk_refunds(v_ev.event_id, 'gig cancelled', v_owner);
  v_id := (v_prep->'refund_ids'->>0)::uuid;
  v_check := pg_temp.dispatch(v_id);
  perform pg_temp.expect((v_check->>'ok')::boolean and (v_check->>'fee_gap_cents')::int = 500, format('full price back, E5 fee gap: %s', v_check));
  perform pg_temp.process(v_id);
  perform pg_temp.expect((select sum(amount_cents) from public.ledger_entries where refund_id = v_id and type = 'refund') = 10000, 'fan gets E100');
  perform pg_temp.expect((select -sum(amount_cents) from public.ledger_entries where order_id = v_o1 and type = 'fee') = 500, 'Ticketiv keeps its E5');
  v_s := public.fn_org_finance_summary_unchecked(v_g, null, null);
  perform pg_temp.expect((v_s->>'owed_to_ticketiv_cents')::int = 500 and (v_s->>'fee_gap_owed_cents')::int = 500
    and (v_s->>'available_cents')::int = 0, format('promoter owes E5: %s', v_s));
  perform pg_temp.expect(((public.admin_promoter_payout_profile(v_g))->'fee_debts'->0->>'amount_cents')::int = 500, 'owner screen lists the fee gap');

  -- Next show takes place: E95 net, less the E5 owed → E90 payable.
  select * into v_next from pg_temp.event_with_ticket(v_g, 'G comeback gig');
  perform pg_temp.paid_order(v_g, v_next.ticket_type_id, v_buyer);
  perform pg_temp.end_event(v_next.event_id);
  v_s := public.fn_org_finance_summary_unchecked(v_g, null, null);
  perform pg_temp.expect((v_s->>'available_cents')::int = 9000, format('E5 deducted from the next payout: %s', v_s));
  begin
    perform public.fn_request_payout_unchecked(v_g, 9001);
    raise exception 'payout ignored the fee gap owed';
  exception when raise_exception then
    if sqlerrm not in ('insufficient_balance', 'funds_held_until_event', 'funds_pending_settlement') then raise; end if;
  end;
  perform public.fn_request_payout_unchecked(v_g, 9000);
  v_s := public.fn_org_finance_summary_unchecked(v_g, null, null);
  perform pg_temp.expect((v_s->>'owed_to_ticketiv_cents')::int = 0 and (v_s->>'fee_gap_owed_cents')::int = 0
    and (v_s->>'fee_gap_total_cents')::int = 500, format('debt settled by the deduction, history kept: %s', v_s));

  -- New tables stay out of the browser.
  perform pg_temp.expect(
    not has_table_privilege('authenticated', 'public.promoter_fee_debts', 'select')
    and not has_table_privilege('authenticated', 'public.payout_settlement_overrides', 'select')
    and not has_table_privilege('service_role', 'public.promoter_fee_debts', 'insert')
    and not has_function_privilege('authenticated', 'public.admin_prepare_event_bulk_refunds(uuid,text,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_set_settlement_wait_override(uuid,integer,text,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_payout_settlement_overview(uuid[])', 'execute')
    and not has_function_privilege('anon', 'public.admin_payout_settlement_overview(uuid[])', 'execute'),
    'new surface is service-role only');
end $$;

rollback;
