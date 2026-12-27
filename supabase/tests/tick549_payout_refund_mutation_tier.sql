-- TICK-549: a read-only platform admin can see payouts and refunds but must
-- not move their money state. 20261225050000_payout_refund_mutation_tier.sql
-- gates fn_transition_payout and fn_transition_refund on
-- app.can_platform_mutate(). This harness is the allow/deny acceptance the
-- ticket asks for: every admin tier, active and inactive, against both RPCs.
-- Isolated release-gate fixture: everything rolls back.
begin;

create function pg_temp.expect(p_ok boolean, p_message text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL %', p_message; end if;
end $$;

-- Act as a signed-in, claimed (non-anonymous) user, as PostgREST would.
create function pg_temp.act_as(p_user uuid) returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_user, 'role', 'authenticated', 'is_anonymous', false)::text,
    true)
$$;

-- True when the call was refused with insufficient_privilege (42501).
create function pg_temp.payout_denied(p_payout uuid) returns boolean language plpgsql as $$
begin
  perform public.fn_transition_payout(p_payout, 'processing'::public.payout_status, null);
  return false;
exception when insufficient_privilege then
  return true;
end $$;

create function pg_temp.refund_denied(p_refund uuid, p_status public.refund_status) returns boolean language plpgsql as $$
begin
  perform public.fn_transition_refund(p_refund, p_status, null, null);
  return false;
exception when insufficient_privilege then
  return true;
end $$;

do $$
declare
  v_read_only uuid := gen_random_uuid();
  v_inactive_super uuid := gen_random_uuid();
  v_finance uuid := gen_random_uuid();
  v_super uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_org_finance uuid := gen_random_uuid();
  v_org uuid;
  v_refund2 uuid;
  v_event uuid;
  v_tt uuid;
  v_order uuid;
  v_payment uuid;
  v_payout uuid;
  v_refund uuid;
  v_status text;
begin
  -- ── Fixture ─────────────────────────────────────────────────────────────
  insert into auth.users (id, email, aud, role, instance_id)
  select u, 'tick549-' || left(u::text, 8) || '@example.test', 'authenticated', 'authenticated',
         '00000000-0000-0000-0000-000000000000'
  from unnest(array[v_read_only, v_inactive_super, v_finance, v_super, v_outsider, v_buyer, v_org_finance]) u;

  insert into public.admin_users (user_id, role_tier, active)
  values (v_read_only, 'read_only_admin', true),
         (v_inactive_super, 'super_admin', false),
         (v_finance, 'finance_admin', true),
         (v_super, 'super_admin', true);

  insert into public.organizations (name, slug, default_currency)
  values ('TICK-549 promoter', 'tick549-' || left(gen_random_uuid()::text, 8), 'SZL')
  returning id into v_org;
  insert into public.org_members (org_id, user_id, role) values (v_org, v_org_finance, 'finance');
  insert into public.events (org_id, title, slug, status)
  values (v_org, 'TICK-549 show', 'tick549-ev-' || left(gen_random_uuid()::text, 8), 'draft')
  returning id into v_event;
  insert into public.ticket_types (event_id, name, price_cents, quota, currency)
  values (v_event, 'GA', 10000, 10, 'SZL') returning id into v_tt;
  insert into public.orders (org_id, buyer_id, total_cents, currency, status, subtotal_cents, channel, item_count)
  values (v_org, v_buyer, 10000, 'SZL', 'paid', 10000, 'online', 1) returning id into v_order;
  insert into public.payments (order_id, provider, amount_cents, currency, status, channel)
  values (v_order, 'cash', 10000, 'SZL', 'succeeded', 'pos') returning id into v_payment;
  insert into public.payouts (org_id, amount_cents, currency, provider, status)
  values (v_org, 1000, 'SZL', 'paystack', 'requested') returning id into v_payout;
  insert into public.refunds (payment_id, amount_cents, currency, status)
  values (v_payment, 1000, 'SZL', 'requested') returning id into v_refund;
  insert into public.refunds (payment_id, amount_cents, currency, status)
  values (v_payment, 500, 'SZL', 'requested') returning id into v_refund2;

  -- ── The admin dashboard calls these RPCs as `authenticated` ─────────────
  perform pg_temp.expect(
    has_function_privilege('authenticated', 'public.fn_transition_payout(uuid,public.payout_status,text)', 'execute')
    and has_function_privilege('authenticated', 'public.fn_transition_refund(uuid,public.refund_status,text,jsonb)', 'execute'),
    'transition RPCs must stay callable by signed-in admins (the gate is inside them)');
  -- No grant check for `anon`: production has no anon execute on either RPC
  -- (checked 27 Dec 2026), but the isolated database rebuilt from the
  -- baseline picks up Supabase's default function grants. The anonymous
  -- session case below checks the behaviour instead.

  -- ── The tier helper itself ──────────────────────────────────────────────
  perform pg_temp.act_as(v_read_only);
  perform pg_temp.expect(app.is_platform_admin(), 'read-only admin is still a platform admin (can view)');
  perform pg_temp.expect(not app.can_platform_mutate(), 'read-only admin must not be a mutating admin');
  perform pg_temp.act_as(v_inactive_super);
  perform pg_temp.expect(not app.can_platform_mutate(), 'an inactive super admin must not mutate');
  perform pg_temp.act_as(v_finance);
  perform pg_temp.expect(app.can_platform_mutate(), 'finance admin must be a mutating admin');

  -- ── Deny: read-only, inactive and non-admin users ───────────────────────
  foreach v_status in array array['read_only', 'inactive_super', 'outsider'] loop
    perform pg_temp.act_as(case v_status
      when 'read_only' then v_read_only
      when 'inactive_super' then v_inactive_super
      else v_outsider end);
    perform pg_temp.expect(pg_temp.payout_denied(v_payout), v_status || ' moved a payout');
    perform pg_temp.expect(pg_temp.refund_denied(v_refund, 'processing'), v_status || ' moved a refund to processing');
    perform pg_temp.expect(pg_temp.refund_denied(v_refund, 'processed'), v_status || ' marked a refund processed');
    perform pg_temp.expect(pg_temp.refund_denied(v_refund, 'cancelled'), v_status || ' cancelled a refund');
  end loop;

  perform pg_temp.expect(
    (select status::text from public.payouts where id = v_payout) = 'requested'
    and (select status::text from public.refunds where id = v_refund) = 'requested',
    'denied calls must leave the payout and refund untouched');

  -- An anonymous (unclaimed) session holding a super admin's id is refused,
  -- and so is a caller with no user at all (the `anon` key).
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_super, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  begin
    perform public.fn_transition_payout(v_payout, 'processing'::public.payout_status, null);
    raise exception 'FAIL an anonymous session moved a payout';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  begin
    perform public.fn_transition_refund(v_refund, 'cancelled'::public.refund_status, null, null);
    raise exception 'FAIL an anonymous session cancelled a refund';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  begin
    perform public.fn_transition_payout(v_payout, 'processing'::public.payout_status, null);
    raise exception 'FAIL the anon key moved a payout';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  begin
    perform public.fn_transition_refund(v_refund, 'cancelled'::public.refund_status, null, null);
    raise exception 'FAIL the anon key cancelled a refund';
  exception when others then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  perform pg_temp.expect(
    (select status::text from public.payouts where id = v_payout) = 'requested'
    and (select status::text from public.refunds where id = v_refund) = 'requested',
    'anonymous calls must leave the payout and refund untouched');

  -- ── Allow: mutating tiers ───────────────────────────────────────────────
  perform pg_temp.act_as(v_finance);
  perform pg_temp.expect(not pg_temp.payout_denied(v_payout), 'finance admin could not move a payout');
  perform pg_temp.expect(
    (select status::text from public.payouts where id = v_payout) = 'processing',
    'finance admin payout move did not land');

  perform pg_temp.act_as(v_super);
  perform pg_temp.expect(not pg_temp.refund_denied(v_refund, 'processing'), 'super admin could not move a refund');
  perform pg_temp.expect(
    (select status::text from public.refunds where id = v_refund) = 'processing',
    'super admin refund move did not land');

  -- The promoter's own finance person keeps the organiser path (processing,
  -- cancelled) but cannot mark a refund processed: that is provider/platform only.
  perform pg_temp.act_as(v_org_finance);
  perform pg_temp.expect(pg_temp.refund_denied(v_refund2, 'processed'), 'org finance marked a refund processed');
  perform pg_temp.expect(not pg_temp.refund_denied(v_refund2, 'cancelled'), 'org finance could not cancel its own refund');
  perform pg_temp.expect(pg_temp.payout_denied(v_payout), 'org finance moved a payout');

  raise notice 'tick549 payout/refund mutation tier: all checks passed';
end $$;

rollback;
