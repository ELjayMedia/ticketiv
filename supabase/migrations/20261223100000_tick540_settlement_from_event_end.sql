-- TICK-540 — the settlement wait counts from the end of the show
-- (owner decision, Lethu, 23 Dec 2026).
--
-- A promoter's money from an event becomes payable only once the settlement
-- wait has passed after that event ends: 4 days by default, or the
-- per-organiser owner override (0–60 days, admin_set_settlement_wait_override,
-- still logged with who/when/old/new/reason). Before 20261223100000 the wait
-- counted from payment capture.
--
-- This rule applies whatever the promoter's tier: a sale long before the
-- show is not payable until the wait after the show has passed. Tier and
-- owner hold percentages (app.event_payout_hold) no longer release money
-- before the show; they are kept, still editable and logged, but have no
-- effect on payouts while this rule stands.
--
-- Cancelled and no-show events never become payable: their money stays held
-- for refunds (fn_refund_funding_check, admin_prepare_event_bulk_refunds),
-- unchanged.
--
-- One function, app.org_payout_position, now decides what is payable. The
-- organiser finance summary, the payout request and the super-admin payout
-- queue (admin_payout_settlement_overview) all read it.

-- ── When an event's money becomes payable ──────────────────────────────────
-- Null when it never will on its own: cancelled, draft or unknown events.
create or replace function app.event_payable_at(p_event uuid)
returns timestamptz
language sql
stable
security definer
set search_path to ''
as $function$
  select app.event_end_at(e.id) + make_interval(days => app.org_settlement_hold_days(e.org_id))
  from public.events e
  where e.id = p_event;
$function$;

revoke all on function app.event_payable_at(uuid) from public, anon, authenticated;

-- ── Per-event holds (same columns as before) ───────────────────────────────
--   source           hold   releases_at
--   cancelled        100%   null (refund path; the owner decides)
--   unknown_event    100%   null
--   before_show      100%   show end + settlement wait
--   settlement_wait  100%   show end + settlement wait
--   payable            0%   show end + settlement wait
create or replace function app.org_payout_holds(p_org uuid)
returns table (
  event_id uuid,
  event_title text,
  event_net_cents bigint,
  hold_bps integer,
  source text,
  releases_at timestamptz,
  held_cents bigint
)
language sql
stable
security definer
set search_path to ''
as $function$
  with order_events as (
    select o.id as order_id, app.order_event_id(o.id) as event_id
    from public.orders o
    where o.org_id = p_org
  ),
  event_net as (
    select oe.event_id,
           sum(case when le.type = 'payment_net' then le.amount_cents
                    when le.type in ('refund', 'reversal') then -le.amount_cents
                    else 0 end)::bigint as net_cents
    from public.ledger_entries le
    join order_events oe on oe.order_id = le.order_id
    where le.org_id = p_org
      and oe.event_id is not null
    group by oe.event_id
  ),
  classified as (
    select en.event_id, e.title, en.net_cents,
           app.event_end_at(e.id) as ends_at,
           app.event_payable_at(e.id) as payable_at,
           e.cancelled_at
    from event_net en
    join public.events e on e.id = en.event_id
  ),
  sourced as (
    select c.*,
           case
             when c.cancelled_at is not null then 'cancelled'
             when c.ends_at is null then 'unknown_event'
             when c.ends_at > now() then 'before_show'
             when c.payable_at > now() then 'settlement_wait'
             else 'payable'
           end as source
    from classified c
  )
  select s.event_id, s.title, s.net_cents,
         case when s.source = 'payable' then 0 else 10000 end,
         s.source,
         case when s.source in ('cancelled', 'unknown_event') then null else s.payable_at end,
         case when s.source = 'payable' then 0::bigint else greatest(s.net_cents, 0) end
  from sourced s;
$function$;

revoke all on function app.org_payout_holds(uuid) from public, anon, authenticated;

-- ── What a promoter can be paid now ────────────────────────────────────────
-- Not date-scoped: it describes now.
--   captured_available   promoter money Ticketiv holds (net - refunds - committed payouts)
--   held_until_event     events not yet over, cancelled or unknown
--   settlement_wait      shows that are over, inside the wait
--   available            captured_available minus both
-- Ticket money not tied to an event (should not exist) waits from capture.
create or replace function app.org_payout_position(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_days integer := app.org_settlement_hold_days(p_org);
  v_net bigint;
  v_refunds bigint;
  v_committed bigint;
  v_before bigint;
  v_wait bigint;
  v_orphan bigint;
  v_next timestamptz;
  v_captured bigint;
begin
  select coalesce(sum(le.amount_cents) filter (where le.type = 'payment_net'), 0),
         coalesce(sum(le.amount_cents) filter (where le.type in ('refund', 'reversal')), 0)
    into v_net, v_refunds
  from public.ledger_entries le
  where le.org_id = p_org;

  select coalesce(sum(po.amount_cents), 0) into v_committed
  from public.payouts po
  where po.org_id = p_org and po.status in ('requested', 'processing', 'paid');

  select coalesce(sum(h.held_cents) filter (where h.source <> 'settlement_wait'), 0),
         coalesce(sum(h.held_cents) filter (where h.source = 'settlement_wait'), 0),
         min(h.releases_at) filter (where h.held_cents > 0 and h.releases_at > now())
    into v_before, v_wait, v_next
  from app.org_payout_holds(p_org) h;

  select coalesce(sum(le.amount_cents), 0) into v_orphan
  from public.ledger_entries le
  where le.org_id = p_org
    and le.type = 'payment_net'
    and le.occurred_at > now() - make_interval(days => v_days)
    and (le.order_id is null or app.order_event_id(le.order_id) is null);

  v_captured := greatest(v_net - v_refunds - v_committed, 0);

  return jsonb_build_object(
    'net_cents', v_net,
    'refunds_cents', v_refunds,
    'committed_cents', v_committed,
    'captured_available_cents', v_captured,
    'held_until_event_cents', v_before,
    'settlement_wait_cents', v_wait + v_orphan,
    'available_cents', greatest(v_captured - v_before - v_wait - v_orphan, 0),
    'available_before_holds_cents', greatest(v_captured - v_wait - v_orphan, 0),
    'settled_net_cents', greatest(v_net - v_before - v_wait - v_orphan, 0),
    'settlement_hold_days', v_days,
    'next_payable_at', v_next
  );
end;
$function$;

revoke all on function app.org_payout_position(uuid) from public, anon, authenticated;

-- ── Finance summary ────────────────────────────────────────────────────────
-- As in 20261222120000, but the payable figures come from
-- app.org_payout_position:
--   available_cents           payable now
--   pending_settlement_cents  shows that are over, inside the settlement wait
--   payout_hold_cents         shows not yet over (and cancelled events)
--   next_payable_at           when the next held money becomes payable
-- gross/fees/net/refunds stay date-scoped; the payable figures are always now.
create or replace function public.fn_org_finance_summary_unchecked(
  p_org_id uuid,
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_currency text;
  v_gross integer := 0;
  v_fees integer := 0;
  v_net integer := 0;
  v_refunds integer := 0;
  v_pending integer := 0;
  v_paid integer := 0;
  v_position jsonb;
  v_holds jsonb := '[]'::jsonb;
  v_owed record;
begin
  if p_org_id is null then
    raise exception 'org_id_required' using errcode = 'P0001';
  end if;

  if not public.is_org_finance_viewer(p_org_id) then
    raise exception 'not_authorized' using errcode = 'P0001';
  end if;

  select coalesce(default_currency, 'SZL') into v_currency
  from public.organizations where id = p_org_id;
  v_currency := coalesce(v_currency, 'SZL');

  select
    coalesce(sum(amount_cents) filter (where type = 'order_gross'), 0),
    coalesce(sum(abs(amount_cents)) filter (where type = 'fee'), 0),
    coalesce(sum(amount_cents) filter (where type = 'payment_net'), 0),
    coalesce(sum(amount_cents) filter (where type in ('refund', 'reversal')), 0)
  into v_gross, v_fees, v_net, v_refunds
  from public.ledger_entries
  where org_id = p_org_id
    and (p_from is null or occurred_at >= p_from)
    and (p_to   is null or occurred_at <  p_to + interval '1 day');

  select
    coalesce(sum(amount_cents) filter (where status in ('requested', 'processing')), 0),
    coalesce(sum(amount_cents) filter (where status = 'paid'), 0)
  into v_pending, v_paid
  from public.payouts
  where org_id = p_org_id;

  v_position := app.org_payout_position(p_org_id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'event_id', h.event_id,
           'event_title', h.event_title,
           'event_net_cents', h.event_net_cents,
           'hold_bps', h.hold_bps,
           'source', h.source,
           'releases_at', h.releases_at,
           'held_cents', h.held_cents
         ) order by h.releases_at nulls first) filter (where h.held_cents > 0), '[]'::jsonb)
    into v_holds
  from app.org_payout_holds(p_org_id) h;

  select * into v_owed from app.promoter_owed(p_org_id);

  return jsonb_build_object(
    'currency', v_currency,
    'gross_cents', v_gross,
    'fees_cents', v_fees,
    'net_cents', v_net,
    'refunds_cents', v_refunds,
    'paid_out_cents', v_paid,
    'pending_payout_cents', v_pending,
    'available_cents', (v_position->>'available_cents')::bigint,
    'available_before_holds_cents', (v_position->>'available_before_holds_cents')::bigint,
    'captured_available_cents', (v_position->>'captured_available_cents')::bigint,
    'settled_net_cents', (v_position->>'settled_net_cents')::bigint,
    'pending_settlement_cents', (v_position->>'settlement_wait_cents')::bigint,
    'payout_hold_cents', (v_position->>'held_until_event_cents')::bigint,
    'payout_holds', v_holds,
    'owed_to_ticketiv_cents', coalesce(v_owed.owed_cents, 0),
    'fee_gap_owed_cents', coalesce(v_owed.fee_gap_owed_cents, 0),
    'fee_gap_total_cents', coalesce(v_owed.fee_gap_total_cents, 0),
    'settlement_hold_days', (v_position->>'settlement_hold_days')::integer,
    'settlement_basis', 'event_end',
    'next_payable_at', v_position->'next_payable_at'
  );
end;
$function$;

revoke all on function public.fn_org_finance_summary_unchecked(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_org_finance_summary_unchecked(uuid, timestamptz, timestamptz) to service_role;

-- ── Payout request ────────────────────────────────────────────────────────
-- As in 20261222100000; the refusal reasons follow the new rule:
--   funds_pending_settlement  the money is from shows that are over, inside the wait
--   funds_held_until_event    the money is from shows not yet over (or cancelled)
--   insufficient_balance      more than the promoter has
create or replace function public.fn_request_payout_unchecked(p_org_id uuid, p_amount_cents integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_currency text;
  v_provider text;
  v_available bigint;
  v_captured_available bigint;
  v_pending_settlement bigint;
  v_held bigint;
  v_summary jsonb;
  v_payout_id uuid;
  v_actor uuid := auth.uid();
begin
  if p_org_id is null then
    raise exception 'org_id_required' using errcode = 'P0001';
  end if;

  if not (public.is_org_admin(p_org_id) or public.is_super_admin(v_actor)) then
    raise exception 'not_authorized' using errcode = 'P0001';
  end if;

  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'invalid_amount' using errcode = 'P0001';
  end if;

  select provider into v_provider
  from public.payout_accounts
  where org_id = p_org_id
  order by created_at
  limit 1;

  if v_provider is null then
    raise exception 'no_payout_account' using errcode = 'P0001';
  end if;

  -- One payout decision per promoter at a time, so two requests cannot both
  -- spend the same balance.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payout:' || p_org_id::text, 0));

  if exists (
    select 1 from public.payouts
    where org_id = p_org_id and status in ('requested', 'processing')
  ) then
    raise exception 'payout_in_progress' using errcode = 'P0001';
  end if;

  v_summary := public.fn_org_finance_summary(p_org_id, null, null);
  v_available := coalesce((v_summary->>'available_cents')::bigint, 0);
  v_captured_available := coalesce((v_summary->>'captured_available_cents')::bigint, v_available);
  v_pending_settlement := coalesce((v_summary->>'pending_settlement_cents')::bigint, 0);
  v_held := coalesce((v_summary->>'payout_hold_cents')::bigint, 0);
  v_currency := v_summary->>'currency';

  if p_amount_cents > v_available then
    if p_amount_cents <= v_available + v_pending_settlement then
      raise exception 'funds_pending_settlement' using errcode = 'P0001';
    end if;

    if p_amount_cents <= v_captured_available then
      raise exception 'funds_held_until_event' using errcode = 'P0001';
    end if;

    raise exception 'insufficient_balance' using errcode = 'P0001';
  end if;

  insert into public.payouts (org_id, amount_cents, currency, provider, status)
  values (p_org_id, p_amount_cents, v_currency, v_provider, 'requested')
  returning id into v_payout_id;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    p_org_id, v_actor, 'payouts', v_payout_id::text, 'insert',
    jsonb_build_object(
      'amount_cents', p_amount_cents,
      'currency', v_currency,
      'status', 'requested',
      'provider', v_provider,
      'settled_available_cents', v_available,
      'captured_available_cents', v_captured_available,
      'pending_settlement_cents', v_pending_settlement,
      'payout_hold_cents', v_held,
      'settlement_hold_days', coalesce((v_summary->>'settlement_hold_days')::integer, 4),
      'settlement_basis', 'event_end'
    )
  );

  return jsonb_build_object(
    'payout_id', v_payout_id,
    'status', 'requested',
    'amount_cents', p_amount_cents,
    'currency', v_currency,
    'settled_available_cents', v_available,
    'captured_available_cents', v_captured_available,
    'pending_settlement_cents', v_pending_settlement,
    'payout_hold_cents', v_held
  );
end;
$function$;

revoke all on function public.fn_request_payout_unchecked(uuid, integer) from public, anon, authenticated;
grant execute on function public.fn_request_payout_unchecked(uuid, integer) to service_role;

-- ── Super-admin payout queue ───────────────────────────────────────────────
-- The same figures for each promoter in the queue, so the queue uses the
-- same rule as the organiser's own finance page. Service role only; the
-- page is gated to admins.
create or replace function public.admin_payout_settlement_overview(p_org_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(jsonb_object_agg(o.id, app.org_payout_position(o.id)), '{}'::jsonb)
  from public.organizations o
  where o.id = any (coalesce(p_org_ids, '{}'::uuid[]));
$function$;

revoke all on function public.admin_payout_settlement_overview(uuid[]) from public, anon, authenticated;
grant execute on function public.admin_payout_settlement_overview(uuid[]) to service_role;

-- ── Owner screen read model: add the payable position ──────────────────────
create or replace function public.admin_promoter_payout_profile(p_org_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select jsonb_build_object(
    'org_id', p_org_id,
    'tier', (select to_jsonb(t) from app.promoter_payout_tier(p_org_id) t),
    'override', (select to_jsonb(o) from public.payout_hold_overrides o where o.org_id = p_org_id and o.event_id is null),
    'event_overrides', coalesce((
      select jsonb_agg(to_jsonb(o) order by o.set_at desc)
      from public.payout_hold_overrides o where o.org_id = p_org_id and o.event_id is not null
    ), '[]'::jsonb),
    'holds', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.releases_at nulls first)
      from app.org_payout_holds(p_org_id) h
    ), '[]'::jsonb),
    'position', app.org_payout_position(p_org_id),
    'settlement_hold_days', app.org_settlement_hold_days(p_org_id),
    'settlement_override', (select to_jsonb(s) from public.payout_settlement_overrides s where s.org_id = p_org_id),
    'owed', (select to_jsonb(w) from app.promoter_owed(p_org_id) w),
    'fee_debts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'event_id', d.event_id, 'order_id', d.order_id, 'refund_id', d.refund_id,
               'amount_cents', d.amount_cents, 'currency', d.currency, 'created_at', d.created_at,
               'refund_status', r.status) order by d.created_at desc)
      from public.promoter_fee_debts d
      join public.refunds r on r.id = d.refund_id
      where d.org_id = p_org_id
    ), '[]'::jsonb)
  );
$function$;

revoke all on function public.admin_promoter_payout_profile(uuid) from public, anon, authenticated;
grant execute on function public.admin_promoter_payout_profile(uuid) to service_role;

comment on table public.payout_settlement_overrides is
  'TICK-540: owner override of the settlement wait after each show (default 4 days) for one organiser. Written only by admin_set_settlement_wait_override.';
