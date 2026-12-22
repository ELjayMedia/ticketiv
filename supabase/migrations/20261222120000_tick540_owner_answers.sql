-- TICK-540 follow-up — the owner's (Lethu's) answers of 22 Dec 2026 to the
-- open questions on 20261222100000_tick539_540_min_fee_payout_holds.sql.
--
--   1. Tiers: first-time 100% held; middle tier 60% after 3 completed shows;
--      top tier 30% after 10 completed shows. Still editable by the owner.
--      (Promoters with 1–2 completed shows stay in the 100% new tier.)
--   2. Refund funding unchanged: the cancelled event's money first, then the
--      promoter's unpaid money from their other events.
--   3. Owner overrides now win over the first-timer 100% rule (still logged).
--   4. The 4-day settlement wait stays; the owner can shorten or lengthen it
--      for one organiser (payout_settlement_overrides, logged).
--   5. Owner-only bulk refund for a cancelled event:
--      admin_prepare_event_bulk_refunds creates one face-value refund per paid
--      order; the app sends each through the same funding check, so none that
--      fails it is sent and every shortfall lands in payout_shortfalls.
--   6. Fans get the full ticket price back; the Ticketiv fee stays
--      non-refundable. The fee gap on a refund (refunded face value beyond
--      what the promoter netted on that order) is no longer a shortfall: it is
--      recorded in promoter_fee_debts as money the promoter owes. The ledger
--      already takes it off the promoter's balance, so it comes out of their
--      next payout; fn_org_finance_summary reports it as fee_gap_owed_cents.

-- ── 1. Tier percentages ─────────────────────────────────────────────────────
-- Only tiers the owner has never edited (updated_by is null) are changed.
do $$
declare
  v_row public.promoter_tiers%rowtype;
  v_target record;
begin
  for v_target in
    select * from (values
      ('new',         'New promoter', 0, 10000,  0, true),
      ('standard',    'Standard',     1, 10000,  1, false),
      ('established', 'Middle tier',  2,  6000,  3, true),
      ('trusted',     'Top tier',     3,  3000, 10, true)
    ) as t(key, name, rank, hold_bps, min_events, active)
  loop
    select * into v_row from public.promoter_tiers where key = v_target.key for update;
    if v_row.id is null or v_row.updated_by is not null then
      continue;
    end if;

    update public.promoter_tiers
    set name = v_target.name,
        pre_event_hold_bps = v_target.hold_bps,
        min_completed_events = v_target.min_events,
        active = v_target.active,
        updated_at = clock_timestamp()
    where id = v_row.id;

    insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
    values (
      null, null, 'promoter_tiers', v_row.id::text, 'update'::public.audit_action,
      jsonb_build_object(
        'business_action', 'set_promoter_tier',
        'source', 'migration 20261222120000 (TICK-540 owner answers, 2026-12-22)',
        'previous', jsonb_build_object('name', v_row.name, 'pre_event_hold_bps', v_row.pre_event_hold_bps,
                                       'min_completed_events', v_row.min_completed_events, 'active', v_row.active),
        'next', jsonb_build_object('name', v_target.name, 'pre_event_hold_bps', v_target.hold_bps,
                                   'min_completed_events', v_target.min_events, 'active', v_target.active)
      )
    );
  end loop;
end;
$$;

-- ── Change-log kinds for the new owner actions ──────────────────────────────
alter table public.payout_hold_change_log drop constraint if exists payout_hold_change_log_kind_check;
alter table public.payout_hold_change_log
  add constraint payout_hold_change_log_kind_check
  check (kind in ('tier_config', 'promoter_override', 'event_override', 'no_show', 'settlement_override', 'bulk_refund'));

-- ── 4. Per-organiser settlement wait ───────────────────────────────────────
create table if not exists public.payout_settlement_overrides (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  settlement_hold_days integer not null check (settlement_hold_days between 0 and 60),
  reason text not null check (length(btrim(reason)) between 3 and 500),
  set_by uuid not null references auth.users (id) on delete restrict,
  set_at timestamptz not null default clock_timestamp()
);

comment on table public.payout_settlement_overrides is
  'TICK-540: owner override of the 4-day settlement wait for one organiser. Written only by admin_set_settlement_wait_override.';

alter table public.payout_settlement_overrides enable row level security;
revoke all on table public.payout_settlement_overrides from anon, authenticated;
revoke insert, update, delete, truncate on table public.payout_settlement_overrides from service_role;
grant select on table public.payout_settlement_overrides to service_role;

create or replace function app.org_settlement_hold_days(p_org uuid)
returns integer
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    (select o.settlement_hold_days from public.payout_settlement_overrides o where o.org_id = p_org),
    4
  );
$function$;

revoke all on function app.org_settlement_hold_days(uuid) from public, anon, authenticated;
grant execute on function app.org_settlement_hold_days(uuid) to service_role;

create or replace function public.admin_set_settlement_wait_override(
  p_org_id uuid,
  p_settlement_hold_days integer,
  p_reason text,
  p_actor_id uuid
)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_old public.payout_settlement_overrides%rowtype;
  v_effective integer;
begin
  if not app.is_owner_admin(p_actor_id) then
    raise exception 'Only the owner (super admin) can change the settlement wait' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'A reason is required';
  end if;
  if p_settlement_hold_days is not null and (p_settlement_hold_days < 0 or p_settlement_hold_days > 60) then
    raise exception 'Settlement wait must be between 0 and 60 days';
  end if;
  if p_org_id is null or not exists (select 1 from public.organizations o where o.id = p_org_id) then
    raise exception 'Promoter not found';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payout:' || p_org_id::text, 0));

  select * into v_old from public.payout_settlement_overrides o where o.org_id = p_org_id for update;

  if p_settlement_hold_days is null then
    delete from public.payout_settlement_overrides o where o.org_id = p_org_id;
  else
    insert into public.payout_settlement_overrides (org_id, settlement_hold_days, reason, set_by, set_at)
    values (p_org_id, p_settlement_hold_days, btrim(p_reason), p_actor_id, clock_timestamp())
    on conflict (org_id) do update
      set settlement_hold_days = excluded.settlement_hold_days,
          reason = excluded.reason,
          set_by = excluded.set_by,
          set_at = excluded.set_at;
  end if;

  v_effective := app.org_settlement_hold_days(p_org_id);

  insert into public.payout_hold_change_log (kind, org_id, actor_id, old_value, new_value, reason)
  values (
    'settlement_override', p_org_id, p_actor_id,
    jsonb_build_object('settlement_hold_days', coalesce(v_old.settlement_hold_days, 4), 'override', v_old.org_id is not null),
    jsonb_build_object('settlement_hold_days', v_effective, 'override', p_settlement_hold_days is not null),
    btrim(p_reason)
  );

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    p_org_id, p_actor_id, 'payout_settlement_overrides', p_org_id::text,
    case when p_settlement_hold_days is null then 'delete'::public.audit_action
         when v_old.org_id is null then 'insert'::public.audit_action
         else 'update'::public.audit_action end,
    jsonb_build_object(
      'business_action', 'set_settlement_wait_override',
      'previous_days', coalesce(v_old.settlement_hold_days, 4),
      'next_days', v_effective,
      'reason', btrim(p_reason)
    )
  );

  return v_effective;
end;
$function$;

revoke all on function public.admin_set_settlement_wait_override(uuid, integer, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_set_settlement_wait_override(uuid, integer, text, uuid) to service_role;

-- ── 3. Owner overrides win over the first-timer rule ────────────────────────
--   cancelled / no-show        → 100%, until the owner resolves it
--   event has taken place      → 0%
--   owner event override       → its percentage
--   owner promoter override    → its percentage
--   owner tier override        → that tier's percentage
--   first-time promoter        → 100%
--   tier from track record     → the tier's percentage
--   nothing configured         → 100%
create or replace function app.event_payout_hold(p_event uuid)
returns table (hold_bps integer, source text, releases_at timestamptz)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_event public.events%rowtype;
  v_end timestamptz;
  v_tier record;
  v_event_override integer;
begin
  select * into v_event from public.events e where e.id = p_event;
  if v_event.id is null then
    return query select 10000, 'unknown_event'::text, null::timestamptz;
    return;
  end if;

  if v_event.cancelled_at is not null then
    return query select 10000, 'cancelled'::text, null::timestamptz;
    return;
  end if;

  v_end := app.event_end_at(p_event);
  if v_end is not null and v_end <= now() then
    return query select 0, 'event_ended'::text, v_end;
    return;
  end if;

  select o.hold_bps into v_event_override
  from public.payout_hold_overrides o
  where o.event_id = p_event;
  if v_event_override is not null then
    return query select v_event_override, 'event_override'::text, v_end;
    return;
  end if;

  select * into v_tier from app.promoter_payout_tier(v_event.org_id);

  if v_tier.override_hold_bps is not null then
    return query select v_tier.override_hold_bps, 'promoter_override'::text, v_end;
    return;
  end if;

  if v_tier.tier_source = 'owner_override' and v_tier.tier_id is not null then
    return query select v_tier.tier_hold_bps, 'tier_override'::text, v_end;
    return;
  end if;

  if v_tier.first_time then
    return query select 10000, 'first_time'::text, v_end;
    return;
  end if;

  if v_tier.tier_id is not null then
    return query select v_tier.tier_hold_bps, 'tier'::text, v_end;
    return;
  end if;

  return query select 10000, 'default'::text, v_end;
end;
$function$;

revoke all on function app.event_payout_hold(uuid) from public, anon, authenticated;

-- ── 6. Fee gaps owed by the promoter ────────────────────────────────────────
create table if not exists public.promoter_fee_debts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  event_id uuid references public.events (id) on delete set null,
  order_id uuid,
  refund_id uuid not null unique references public.refunds (id) on delete cascade,
  amount_cents integer not null check (amount_cents > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists promoter_fee_debts_org_idx on public.promoter_fee_debts (org_id, created_at desc);

comment on table public.promoter_fee_debts is
  'TICK-540: the Ticketiv fee gap on a refund (face value refunded beyond what the promoter netted on the order). Counts once the refund is processed; the ledger takes it off the promoter''s balance, so it comes out of their next payout.';

alter table public.promoter_fee_debts enable row level security;
revoke all on table public.promoter_fee_debts from anon, authenticated;
revoke insert, update, delete, truncate on table public.promoter_fee_debts from service_role;
grant select on table public.promoter_fee_debts to service_role;

-- What the promoter owes Ticketiv right now (all time): their refunds and
-- committed payouts beyond their ticket money, and the part of that which is
-- fee gaps from processed refunds.
create or replace function app.promoter_owed(p_org uuid)
returns table (owed_cents bigint, fee_gap_owed_cents bigint, fee_gap_total_cents bigint)
language sql
stable
security definer
set search_path to ''
as $function$
  with balance as (
    select
      coalesce((select sum(le.amount_cents) filter (where le.type = 'payment_net')
                from public.ledger_entries le where le.org_id = p_org), 0)::bigint as net,
      coalesce((select sum(le.amount_cents) filter (where le.type in ('refund', 'reversal'))
                from public.ledger_entries le where le.org_id = p_org), 0)::bigint as refunds,
      coalesce((select sum(po.amount_cents) from public.payouts po
                where po.org_id = p_org and po.status in ('requested', 'processing', 'paid')), 0)::bigint as committed
  ),
  gaps as (
    select coalesce(sum(d.amount_cents), 0)::bigint as total
    from public.promoter_fee_debts d
    join public.refunds r on r.id = d.refund_id
    where d.org_id = p_org and r.status = 'processed'
  )
  select greatest(b.refunds + b.committed - b.net, 0),
         least(greatest(b.refunds + b.committed - b.net, 0), g.total),
         g.total
  from balance b, gaps g;
$function$;

revoke all on function app.promoter_owed(uuid) from public, anon, authenticated;

-- ── Funding check: the fee gap is owed, not a shortfall ─────────────────────
-- As in 20261222100000, plus:
--   fee gap = face value refunded on this order beyond the promoter's net on
--             it (incremental for this refund). It is let through and
--             recorded in promoter_fee_debts.
--   cover needed = refund - fee gap, from the promoter's money Ticketiv
--             still holds (this event first, then their other unpaid money).
--   Anything beyond that is a shortfall: recorded, and the refund is not sent
--   unless the owner explicitly releases it.
create or replace function public.fn_refund_funding_check(
  p_refund_id uuid,
  p_owner_release_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_refund public.refunds%rowtype;
  v_order public.orders%rowtype;
  v_event uuid;
  v_face_value bigint;
  v_order_net bigint;
  v_other_refunds bigint;
  v_fee_gap bigint;
  v_needed bigint;
  v_net bigint;
  v_refunded bigint;
  v_in_flight bigint;
  v_payouts bigint;
  v_cover bigint;
  v_event_funds bigint;
  v_covered bigint;
  v_shortfall bigint;
  v_existing public.payout_shortfalls%rowtype;
  v_release boolean := false;
  v_ok boolean;
begin
  select * into v_refund from public.refunds r where r.id = p_refund_id;
  if v_refund.id is null then
    raise exception 'refund_not_found' using errcode = 'P0002';
  end if;

  select o.* into v_order
  from public.payments p
  join public.orders o on o.id = p.order_id
  where p.id = v_refund.payment_id;
  if v_order.id is null then
    raise exception 'refund_payment_has_no_order' using errcode = 'P0002';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payout:' || v_order.org_id::text, 0));

  v_event := app.order_event_id(v_order.id);

  -- Face value: what the buyer paid for the tickets themselves (never the fee).
  v_face_value := greatest(coalesce(v_order.order_price_cents, v_order.subtotal_cents, v_order.total_cents, 0), 0);
  v_order_net := greatest(coalesce(v_order.organizer_net_cents,
                                   v_order.total_cents - coalesce(v_order.platform_fee_cents, 0), 0), 0);

  select coalesce(sum(r.amount_cents), 0) into v_other_refunds
  from public.refunds r
  join public.payments p on p.id = r.payment_id
  where p.order_id = v_order.id
    and r.id <> v_refund.id
    and r.status in ('processing', 'processed');

  if v_refund.amount_cents > v_face_value - v_other_refunds then
    raise exception 'refund_exceeds_face_value: refund % exceeds remaining face value % (Ticketiv fee is non-refundable)',
      v_refund.amount_cents, greatest(v_face_value - v_other_refunds, 0)
      using errcode = 'P0001';
  end if;

  v_fee_gap := least(
    v_refund.amount_cents,
    greatest(v_other_refunds + v_refund.amount_cents - v_order_net, 0) - greatest(v_other_refunds - v_order_net, 0)
  );
  v_needed := v_refund.amount_cents - v_fee_gap;

  select
    coalesce(sum(le.amount_cents) filter (where le.type = 'payment_net'), 0),
    coalesce(sum(le.amount_cents) filter (where le.type in ('refund', 'reversal')), 0)
  into v_net, v_refunded
  from public.ledger_entries le
  where le.org_id = v_order.org_id;

  select coalesce(sum(r.amount_cents), 0) into v_in_flight
  from public.refunds r
  join public.payments p on p.id = r.payment_id
  join public.orders o on o.id = p.order_id
  where o.org_id = v_order.org_id
    and r.id <> v_refund.id
    and r.status = 'processing';

  select coalesce(sum(po.amount_cents), 0) into v_payouts
  from public.payouts po
  where po.org_id = v_order.org_id
    and po.status in ('requested', 'processing', 'paid');

  -- Fee gaps of refunds still in flight were let through without cover;
  -- add them back so the promoter's own money is not double-counted.
  v_cover := greatest(v_net - v_refunded - v_in_flight - v_payouts + coalesce((
    select sum(d.amount_cents)
    from public.promoter_fee_debts d
    join public.refunds r on r.id = d.refund_id
    where d.org_id = v_order.org_id and d.refund_id <> v_refund.id and r.status = 'processing'
  ), 0), 0);

  select coalesce(h.event_net_cents, 0) into v_event_funds
  from app.org_payout_holds(v_order.org_id) h
  where h.event_id = v_event;
  -- Less what refunds already on their way take from this event (their fee
  -- gaps excepted), and never more than the promoter's money overall.
  v_event_funds := least(greatest(coalesce(v_event_funds, 0) - coalesce((
    select sum(r.amount_cents - coalesce(d.amount_cents, 0))
    from public.refunds r
    join public.payments p on p.id = r.payment_id
    left join public.promoter_fee_debts d on d.refund_id = r.id
    where r.id <> v_refund.id
      and r.status = 'processing'
      and app.order_event_id(p.order_id) = v_event
  ), 0), 0), v_cover);

  v_covered := least(v_needed, v_cover);
  v_shortfall := v_needed - v_covered;

  select * into v_existing from public.payout_shortfalls s where s.refund_id = v_refund.id for update;

  if v_shortfall <= 0 then
    if v_existing.id is not null and v_existing.status = 'open' then
      update public.payout_shortfalls s
      set status = 'recovered', updated_at = clock_timestamp(),
          resolution_note = coalesce(resolution_note || E'\n', '') || 'Covered by promoter funds at dispatch.'
      where s.id = v_existing.id;
    end if;
  else
    v_release := p_owner_release_by is not null and app.is_owner_admin(p_owner_release_by);

    if v_existing.id is null then
      insert into public.payout_shortfalls (
        org_id, event_id, order_id, refund_id, refund_amount_cents, covered_cents, shortfall_cents,
        currency, status, resolved_by, resolution_note
      )
      values (
        v_order.org_id, v_event, v_order.id, v_refund.id, v_refund.amount_cents, v_covered + v_fee_gap, v_shortfall,
        v_refund.currency,
        case when v_release then 'owner_released' else 'open' end,
        case when v_release then p_owner_release_by else null end,
        case when v_release then 'Owner released the refund; shortfall to recover from the promoter.' else null end
      );
    else
      update public.payout_shortfalls s
      set refund_amount_cents = v_refund.amount_cents,
          covered_cents = v_covered + v_fee_gap,
          shortfall_cents = v_shortfall,
          status = case when v_release then 'owner_released' else s.status end,
          resolved_by = case when v_release then p_owner_release_by else s.resolved_by end,
          resolution_note = case when v_release
            then coalesce(s.resolution_note || E'\n', '') || 'Owner released the refund; shortfall to recover from the promoter.'
            else s.resolution_note end,
          updated_at = clock_timestamp()
      where s.id = v_existing.id;
    end if;

    if v_release then
      insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
      values (
        v_order.org_id, p_owner_release_by, 'payout_shortfalls', v_refund.id::text, 'other'::public.audit_action,
        jsonb_build_object('business_action', 'release_refund_with_shortfall',
                           'refund_id', v_refund.id, 'shortfall_cents', v_shortfall, 'covered_cents', v_covered,
                           'fee_gap_cents', v_fee_gap)
      );
    end if;
  end if;

  v_ok := v_shortfall <= 0 or v_release;

  -- Record (or clear) the fee gap the promoter will owe once this refund is processed.
  if v_ok and v_fee_gap > 0 then
    insert into public.promoter_fee_debts (org_id, event_id, order_id, refund_id, amount_cents, currency)
    values (v_order.org_id, v_event, v_order.id, v_refund.id, v_fee_gap, v_refund.currency)
    on conflict (refund_id) do update set amount_cents = excluded.amount_cents;
  else
    delete from public.promoter_fee_debts d where d.refund_id = v_refund.id;
  end if;

  return jsonb_build_object(
    'ok', v_ok,
    'refund_id', v_refund.id,
    'org_id', v_order.org_id,
    'event_id', v_event,
    'currency', v_refund.currency,
    'refund_amount_cents', v_refund.amount_cents,
    'face_value_remaining_cents', greatest(v_face_value - v_other_refunds, 0),
    'promoter_funds_cents', v_cover,
    'fee_gap_cents', v_fee_gap,
    'covered_from_event_cents', least(v_covered, v_event_funds),
    'covered_from_other_cents', v_covered - least(v_covered, v_event_funds),
    'covered_cents', v_covered,
    'shortfall_cents', greatest(v_shortfall, 0),
    'owner_released', v_release
  );
end;
$function$;

revoke all on function public.fn_refund_funding_check(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_refund_funding_check(uuid, uuid) to service_role;

-- ── Finance summary: per-organiser wait, money owed ─────────────────────────
-- As in 20261222100000, with the settlement wait from
-- app.org_settlement_hold_days and three new keys:
--   owed_to_ticketiv_cents  what the promoter owes now (comes out of the next payout)
--   fee_gap_owed_cents      the part of that which is refund fee gaps
--   fee_gap_total_cents     all fee gaps from processed refunds, ever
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
  v_committed integer := 0;
  v_pending integer := 0;
  v_paid integer := 0;
  v_captured_available integer := 0;
  v_settled_net integer := 0;
  v_available_before_holds integer := 0;
  v_available integer := 0;
  v_pending_settlement integer := 0;
  v_held bigint := 0;
  v_holds jsonb := '[]'::jsonb;
  v_owed record;
  v_settlement_hold_days integer;
  v_settlement_cutoff timestamptz;
begin
  if p_org_id is null then
    raise exception 'org_id_required' using errcode = 'P0001';
  end if;

  if not public.is_org_finance_viewer(p_org_id) then
    raise exception 'not_authorized' using errcode = 'P0001';
  end if;

  v_settlement_hold_days := app.org_settlement_hold_days(p_org_id);
  v_settlement_cutoff := now() - make_interval(days => v_settlement_hold_days);

  select coalesce(default_currency, 'SZL') into v_currency
  from public.organizations where id = p_org_id;
  v_currency := coalesce(v_currency, 'SZL');

  select
    coalesce(sum(amount_cents) filter (where type = 'order_gross'), 0),
    coalesce(sum(abs(amount_cents)) filter (where type = 'fee'), 0),
    coalesce(sum(amount_cents) filter (where type = 'payment_net'), 0),
    coalesce(sum(amount_cents) filter (where type in ('refund', 'reversal')), 0),
    coalesce(sum(amount_cents) filter (where type = 'payment_net' and occurred_at <= v_settlement_cutoff), 0)
  into v_gross, v_fees, v_net, v_refunds, v_settled_net
  from public.ledger_entries
  where org_id = p_org_id
    and (p_from is null or occurred_at >= p_from)
    and (p_to   is null or occurred_at <  p_to + interval '1 day');

  -- Payout figures are not date-scoped; they reflect committed outflow.
  select
    coalesce(sum(amount_cents) filter (where status in ('requested', 'processing', 'paid')), 0),
    coalesce(sum(amount_cents) filter (where status in ('requested', 'processing')), 0),
    coalesce(sum(amount_cents) filter (where status = 'paid'), 0)
  into v_committed, v_pending, v_paid
  from public.payouts
  where org_id = p_org_id;

  -- Holds and money owed are not date-scoped either: they describe now.
  select coalesce(sum(h.held_cents), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'event_id', h.event_id,
           'event_title', h.event_title,
           'event_net_cents', h.event_net_cents,
           'hold_bps', h.hold_bps,
           'source', h.source,
           'releases_at', h.releases_at,
           'held_cents', h.held_cents
         ) order by h.releases_at nulls first) filter (where h.held_cents > 0), '[]'::jsonb)
    into v_held, v_holds
  from app.org_payout_holds(p_org_id) h;

  select * into v_owed from app.promoter_owed(p_org_id);

  v_captured_available := greatest(0, v_net - v_refunds - v_committed);
  v_available_before_holds := greatest(0, v_settled_net - v_refunds - v_committed);
  v_available := greatest(0, least(v_settled_net::bigint, v_net::bigint - v_held) - v_refunds - v_committed)::integer;
  v_pending_settlement := greatest(0, v_captured_available - v_available_before_holds);

  return jsonb_build_object(
    'currency', v_currency,
    'gross_cents', v_gross,
    'fees_cents', v_fees,
    'net_cents', v_net,
    'refunds_cents', v_refunds,
    'paid_out_cents', v_paid,
    'pending_payout_cents', v_pending,
    'available_cents', v_available,
    'available_before_holds_cents', v_available_before_holds,
    'captured_available_cents', v_captured_available,
    'settled_net_cents', v_settled_net,
    'pending_settlement_cents', v_pending_settlement,
    'payout_hold_cents', v_held,
    'payout_holds', v_holds,
    'owed_to_ticketiv_cents', coalesce(v_owed.owed_cents, 0),
    'fee_gap_owed_cents', coalesce(v_owed.fee_gap_owed_cents, 0),
    'fee_gap_total_cents', coalesce(v_owed.fee_gap_total_cents, 0),
    'settlement_hold_days', v_settlement_hold_days,
    'settlement_cutoff', v_settlement_cutoff
  );
end;
$function$;

revoke all on function public.fn_org_finance_summary_unchecked(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_org_finance_summary_unchecked(uuid, timestamptz, timestamptz) to service_role;

-- ── 5. Bulk refund for a cancelled event (owner only) ───────────────────────
-- Prepares one refund per paid order of a cancelled event, for the order's
-- remaining face value (the full ticket price; the Ticketiv fee is never
-- refunded), and returns the refunds to send. Nothing is sent here: the app
-- dispatches each through initiateRefund, which runs fn_refund_funding_check
-- and sends none that fails it. Safe to run again: orders with a refund
-- already in progress are skipped, and bulk refunds still waiting are
-- returned again so a partly finished run can be resumed.
create or replace function public.admin_prepare_event_bulk_refunds(
  p_event_id uuid,
  p_reason text,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_event public.events%rowtype;
  v_order record;
  v_payment public.payments%rowtype;
  v_face bigint;
  v_prior bigint;
  v_amount bigint;
  v_refund_id uuid;
  v_items jsonb;
  v_ids uuid[] := '{}';
  v_created integer := 0;
  v_resumed integer := 0;
  v_skipped integer := 0;
  v_total bigint := 0;
begin
  if not app.is_owner_admin(p_actor_id) then
    raise exception 'Only the owner (super admin) can bulk refund an event' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'A reason is required';
  end if;

  select * into v_event from public.events e where e.id = p_event_id;
  if v_event.id is null then
    raise exception 'Event not found';
  end if;
  if v_event.cancelled_at is null then
    raise exception 'Only a cancelled or no-show event can be bulk refunded';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payout:' || v_event.org_id::text, 0));

  for v_order in
    select o.*
    from public.orders o
    where o.org_id = v_event.org_id
      and o.status = 'paid'::public.order_status
      and exists (
        select 1 from public.order_items oi
        join public.ticket_types tt on tt.id = oi.ticket_type_id
        where oi.order_id = o.id and tt.event_id = p_event_id
      )
    order by o.created_at, o.id
  loop
    select p.* into v_payment
    from public.payments p
    where p.order_id = v_order.id
      and p.status::text = 'succeeded'
    order by p.created_at desc
    limit 1;
    if v_payment.id is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- A bulk refund from an earlier run that was never sent: send it again.
    select r.id into v_refund_id
    from public.refunds r
    where r.payment_id = v_payment.id
      and r.status = 'requested'
      and r.provider_payload->>'source' = 'bulk_cancelled_event'
    limit 1;
    if v_refund_id is not null then
      v_ids := v_ids || v_refund_id;
      v_resumed := v_resumed + 1;
      continue;
    end if;

    -- Anything else in progress for this order: leave it alone.
    if exists (
      select 1 from public.refunds r
      join public.payments p on p.id = r.payment_id
      where p.order_id = v_order.id and r.status in ('requested', 'processing')
    ) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_face := greatest(coalesce(v_order.order_price_cents, v_order.subtotal_cents, v_order.total_cents, 0), 0);
    select coalesce(sum(r.amount_cents), 0) into v_prior
    from public.refunds r
    join public.payments p on p.id = r.payment_id
    where p.order_id = v_order.id and r.status = 'processed';
    v_amount := least(v_face - v_prior, v_payment.amount_cents);
    if v_amount <= 0 then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- Spread the amount over the tickets still live (price order), so the
    -- refund trigger marks each refunded ticket.
    select coalesce(jsonb_agg(jsonb_build_object(
             'order_item_id', x.id, 'amount_cents', x.share, 'currency', v_payment.currency)
             order by x.rn), '[]'::jsonb)
      into v_items
    from (
      select oi.id,
             row_number() over (order by tt.price_cents desc, oi.id) as rn,
             least(tt.price_cents,
                   greatest(v_amount - coalesce(sum(tt.price_cents) over (
                     order by tt.price_cents desc, oi.id rows between unbounded preceding and 1 preceding), 0), 0)) as share
      from public.order_items oi
      join public.ticket_types tt on tt.id = oi.ticket_type_id
      where oi.order_id = v_order.id
        and oi.refunded_at is null
        and oi.revoked_at is null
    ) x
    where x.share > 0;

    -- Keep the refund equal to the per-ticket lines the trigger will ledger.
    if jsonb_array_length(v_items) > 0 then
      select least(v_amount, coalesce(sum((i->>'amount_cents')::bigint), 0)) into v_amount
      from jsonb_array_elements(v_items) i;
    end if;

    insert into public.refunds (payment_id, amount_cents, currency, type, status, initiated_by, provider_payload)
    values (
      v_payment.id, v_amount, v_payment.currency,
      case when v_prior = 0 and v_amount = v_payment.amount_cents then 'full'::public.refund_type else 'partial'::public.refund_type end,
      'requested', p_actor_id,
      jsonb_build_object(
        'source', 'bulk_cancelled_event',
        'event_id', p_event_id,
        'payment_provider', v_payment.provider,
        'reason', btrim(p_reason)
      ) || case when jsonb_array_length(v_items) > 0 then jsonb_build_object('items', v_items) else '{}'::jsonb end
    )
    returning id into v_refund_id;

    v_ids := v_ids || v_refund_id;
    v_created := v_created + 1;
    v_total := v_total + v_amount;
  end loop;

  insert into public.payout_hold_change_log (kind, org_id, event_id, actor_id, old_value, new_value, reason)
  values (
    'bulk_refund', v_event.org_id, p_event_id, p_actor_id, null,
    jsonb_build_object('created', v_created, 'resumed', v_resumed, 'skipped', v_skipped, 'amount_cents', v_total),
    btrim(p_reason)
  );

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    v_event.org_id, p_actor_id, 'events', p_event_id::text, 'other'::public.audit_action,
    jsonb_build_object('business_action', 'prepare_event_bulk_refunds', 'created', v_created,
                       'resumed', v_resumed, 'skipped', v_skipped, 'amount_cents', v_total,
                       'reason', btrim(p_reason))
  );

  return jsonb_build_object(
    'event_id', p_event_id,
    'org_id', v_event.org_id,
    'refund_ids', to_jsonb(v_ids),
    'created', v_created,
    'resumed', v_resumed,
    'skipped', v_skipped,
    'amount_cents', v_total
  );
end;
$function$;

revoke all on function public.admin_prepare_event_bulk_refunds(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_prepare_event_bulk_refunds(uuid, text, uuid) to service_role;

-- ── Owner screen read model ────────────────────────────────────────────────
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
