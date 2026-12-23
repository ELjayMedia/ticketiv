-- TICK-539 / TICK-540 — business rules decided by the owner on 22 Dec 2026.
--
-- TICK-539 Minimum per-ticket fee
--   Ticketiv fee per paid ticket = max(percent + fixed, minimum), capped at the
--   ticket price. The minimum is a super-admin setting on the existing
--   versioned platform_fee_settings row (seeded at E2.50 = 250 cents). Orders
--   snapshot it, so orders placed before this migration price exactly as before.
--
-- TICK-540 Payout holds
--   · Every promoter's ticket money for an event is held until the event has
--     taken place (default 100%).
--   · First-time promoters (no completed event yet): always 100% held.
--   · Promoter tiers (public.promoter_tiers) are configurable; a promoter is
--     placed automatically in the highest active tier whose track-record
--     thresholds it meets. Each tier has its own pre-event hold percentage.
--   · The owner (super_admin) can override the tier or the hold for any
--     promoter, or the hold for a single event. Every override and every tier
--     change is written to the append-only public.payout_hold_change_log.
--   · Held money is subtracted from the payable balance in
--     fn_org_finance_summary_unchecked, so fn_request_payout enforces it.
--
-- TICK-540 Cancelled / no-show events
--   · Cancelled (or no-show) events stay 100% held.
--   · Fans get the face value back; the Ticketiv fee is non-refundable.
--     fn_refund_funding_check refuses any refund above the order's remaining
--     face value.
--   · Refunds are paid from the promoter's money Ticketiv still holds (that
--     event first, then the promoter's other unpaid balance). If that does not
--     cover the refund, the shortfall is recorded in public.payout_shortfalls
--     and the refund is NOT sent: Ticketiv's own money is never used
--     automatically. Only the owner can release such a refund, explicitly.

-- ════════════════════════════════════════════════════════════════════════════
-- TICK-539 — minimum per-ticket fee
-- ════════════════════════════════════════════════════════════════════════════

alter table public.platform_fee_settings
  add column if not exists min_per_ticket_cents integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'platform_fee_settings_min_per_ticket_nonnegative'
      and conrelid = 'public.platform_fee_settings'::regclass
  ) then
    alter table public.platform_fee_settings
      add constraint platform_fee_settings_min_per_ticket_nonnegative check (min_per_ticket_cents >= 0);
  end if;
end;
$$;

comment on column public.platform_fee_settings.min_per_ticket_cents is
  'TICK-539: minimum Ticketiv fee per paid ticket, in cents. Fee = least(price, greatest(round(price*percent_bps/10000)+fixed, min)).';

-- Seed the owner's E2.50 minimum as a new version of the active rate (same
-- percentage and fixed amount), so it is visible in the fee history and audit.
do $$
declare
  v_previous public.platform_fee_settings%rowtype;
  v_new_id uuid;
  v_now timestamptz := clock_timestamp();
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('platform_fee_settings', 0));

  select * into v_previous
  from public.platform_fee_settings
  where active is true
  order by effective_from desc, created_at desc
  limit 1
  for update;

  if v_previous.id is not null and v_previous.min_per_ticket_cents = 250 then
    return;
  end if;

  if v_previous.id is not null then
    update public.platform_fee_settings set active = false where id = v_previous.id;
  end if;

  insert into public.platform_fee_settings (
    percent_bps, fixed_per_ticket_cents, min_per_ticket_cents, currency, active, effective_from, created_by
  )
  values (
    coalesce(v_previous.percent_bps, 0), coalesce(v_previous.fixed_per_ticket_cents, 0), 250,
    coalesce(v_previous.currency, 'SZL'), true, v_now, null
  )
  returning id into v_new_id;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    null, null, 'platform_fee_settings', v_new_id::text, 'update'::public.audit_action,
    jsonb_build_object(
      'business_action', 'set_platform_fee',
      'source', 'migration 20261222100000 (TICK-539, owner decision 2026-12-22)',
      'previous_setting_id', v_previous.id,
      'new_setting_id', v_new_id,
      'effective_from', v_now,
      'previous', case when v_previous.id is null then null else jsonb_build_object(
        'percent_bps', v_previous.percent_bps,
        'fixed_per_ticket_cents', v_previous.fixed_per_ticket_cents,
        'min_per_ticket_cents', v_previous.min_per_ticket_cents,
        'currency', v_previous.currency
      ) end,
      'next', jsonb_build_object(
        'percent_bps', coalesce(v_previous.percent_bps, 0),
        'fixed_per_ticket_cents', coalesce(v_previous.fixed_per_ticket_cents, 0),
        'min_per_ticket_cents', 250,
        'currency', coalesce(v_previous.currency, 'SZL'),
        'fees_paid_by', 'organizer'
      )
    )
  );
end;
$$;

-- The writer gains the minimum. The three-argument version is dropped so no
-- caller can save a rate that silently resets the minimum.
drop function if exists public.admin_set_platform_fee(integer, integer, uuid);

create or replace function public.admin_set_platform_fee(
  p_percent_bps integer,
  p_fixed_per_ticket_cents integer,
  p_min_per_ticket_cents integer,
  p_actor_id uuid
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_previous public.platform_fee_settings%rowtype;
  v_new_id uuid;
  v_now timestamptz := clock_timestamp();
begin
  if p_actor_id is null then
    raise exception 'Admin actor is required';
  end if;
  if not exists (
    select 1 from public.admin_users au
    where au.user_id = p_actor_id and au.active is true and au.role_tier::text = 'super_admin'
  ) then
    raise exception 'Only a super admin can change the platform fee' using errcode = '42501';
  end if;
  if p_percent_bps is null or p_percent_bps < 0 or p_percent_bps > 10000 then
    raise exception 'Percentage must be between 0 and 10000 basis points';
  end if;
  if p_fixed_per_ticket_cents is null or p_fixed_per_ticket_cents < 0 then
    raise exception 'Fixed fee per ticket cannot be negative';
  end if;
  if p_min_per_ticket_cents is null or p_min_per_ticket_cents < 0 then
    raise exception 'Minimum fee per ticket cannot be negative';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('platform_fee_settings', 0));

  select * into v_previous
  from public.platform_fee_settings
  where active is true
  order by effective_from desc, created_at desc
  limit 1
  for update;

  if v_previous.id is not null then
    update public.platform_fee_settings set active = false where id = v_previous.id;
  end if;

  insert into public.platform_fee_settings (
    percent_bps, fixed_per_ticket_cents, min_per_ticket_cents, currency, active, effective_from, created_by
  )
  values (
    p_percent_bps, p_fixed_per_ticket_cents, p_min_per_ticket_cents,
    coalesce(v_previous.currency, 'SZL'), true, v_now, p_actor_id
  )
  returning id into v_new_id;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    null,
    p_actor_id,
    'platform_fee_settings',
    v_new_id::text,
    case when v_previous.id is null then 'insert'::public.audit_action else 'update'::public.audit_action end,
    jsonb_build_object(
      'business_action', 'set_platform_fee',
      'previous_setting_id', v_previous.id,
      'new_setting_id', v_new_id,
      'effective_from', v_now,
      'previous', case when v_previous.id is null then null else jsonb_build_object(
        'percent_bps', v_previous.percent_bps,
        'fixed_per_ticket_cents', v_previous.fixed_per_ticket_cents,
        'min_per_ticket_cents', v_previous.min_per_ticket_cents,
        'currency', v_previous.currency
      ) end,
      'next', jsonb_build_object(
        'percent_bps', p_percent_bps,
        'fixed_per_ticket_cents', p_fixed_per_ticket_cents,
        'min_per_ticket_cents', p_min_per_ticket_cents,
        'currency', coalesce(v_previous.currency, 'SZL'),
        'fees_paid_by', 'organizer'
      )
    )
  );

  return v_new_id;
end;
$function$;

revoke all on function public.admin_set_platform_fee(integer, integer, integer, uuid) from public;
revoke all on function public.admin_set_platform_fee(integer, integer, integer, uuid) from anon, authenticated;
grant execute on function public.admin_set_platform_fee(integer, integer, integer, uuid) to service_role;

-- Order pricing trigger: identical to 20261101130000 except that
-- platform_fee_settings snapshots now carry the minimum, and each paid ticket
-- pays least(price, greatest(percent + fixed, minimum)). Snapshots taken before
-- this migration have no minimum key and price with 0, exactly as before.
create or replace function app.recompute_order_totals()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'app'
as $function$
declare
  v_subtotal integer := 0;
  v_count integer := 0;
  v_adjustments integer := 0;
  v_snap jsonb := new.pricing_plan_snapshot;
  v_setting public.platform_fee_settings%rowtype;
  v_platform_bps integer;
  v_fixed_per_ticket integer;
  v_min_per_ticket integer;
  v_processor_bps integer;
  v_processor_fixed integer;
  v_min integer;
  v_max integer;
  v_payer public.fee_payer;
  v_money record;
  v_priced integer;
  v_platform integer;
  v_buyer integer;
begin
  -- Only standard ticket sales are priced by the platform-fee model.
  if new.channel is distinct from 'online'::public.sales_channel
     and new.channel is distinct from 'pos'::public.sales_channel then
    return new;
  end if;

  -- Settled orders keep the totals they were paid (or failed / refunded) on.
  if tg_op = 'UPDATE' and old.status is distinct from 'pending'::public.order_status then
    return new;
  end if;

  select coalesce(sum(tt.price_cents), 0), count(*)
    into v_subtotal, v_count
  from public.order_items oi
  join public.ticket_types tt on tt.id = oi.ticket_type_id
  where oi.order_id = new.id
    and oi.revoked_at is null;

  -- Nothing to price yet (e.g. waitlist order before fulfilment): keep RPC totals.
  if v_count = 0 then
    return new;
  end if;

  select coalesce(sum(amount_cents), 0)
    into v_adjustments
  from public.order_adjustments
  where order_id = new.id;

  if v_snap is null then
    select * into v_setting
    from public.platform_fee_settings
    where active is true
    order by effective_from desc
    limit 1;

    v_snap := jsonb_build_object(
      'source', 'platform_fee_settings',
      'setting_id', v_setting.id,
      'platform_percent_bps', coalesce(v_setting.percent_bps, 0),
      'platform_fixed_per_ticket_cents', coalesce(v_setting.fixed_per_ticket_cents, 0),
      'platform_min_per_ticket_cents', coalesce(v_setting.min_per_ticket_cents, 0),
      'processor_percent_bps', 0,
      'processor_fixed_cents', 0,
      'fees_paid_by', 'organizer',
      'snapshot_at', now()
    );
    new.pricing_plan_snapshot := v_snap;
    new.fees_paid_by := 'organizer'::public.fee_payer;
  end if;

  if v_snap->>'source' = 'platform_fee_settings' then
    v_platform_bps := coalesce((v_snap->>'platform_percent_bps')::integer, 0);
    v_fixed_per_ticket := coalesce((v_snap->>'platform_fixed_per_ticket_cents')::integer, 0);
    v_min_per_ticket := coalesce((v_snap->>'platform_min_per_ticket_cents')::integer, 0);
    v_payer := coalesce(new.fees_paid_by, (v_snap->>'fees_paid_by')::public.fee_payer, 'organizer'::public.fee_payer);

    -- Per ticket: percent of its price plus the fixed amount, at least the
    -- minimum (TICK-539), capped at the price. Free tickets pay nothing.
    select coalesce(sum(
             least(
               tt.price_cents,
               greatest(
                 round((tt.price_cents::numeric * v_platform_bps) / 10000)::integer + v_fixed_per_ticket,
                 v_min_per_ticket
               )
             )
           ) filter (where tt.price_cents > 0), 0)
      into v_platform
    from public.order_items oi
    join public.ticket_types tt on tt.id = oi.ticket_type_id
    where oi.order_id = new.id
      and oi.revoked_at is null;

    v_priced := greatest(v_subtotal + v_adjustments, 0);
    v_platform := least(v_platform, v_priced);
    v_buyer := v_priced + case when v_payer = 'buyer'::public.fee_payer then v_platform else 0 end;

    new.subtotal_cents := v_subtotal;
    new.item_count := v_count;
    new.total_cents := v_buyer;
    new.platform_fee_cents := v_platform;
    new.processor_fee_cents := 0;
    new.organizer_net_cents := v_buyer - v_platform;
    new.currency := coalesce(new.currency, 'SZL');
    new.order_price_cents := v_subtotal + v_adjustments;
    new.order_platform_fee_cents := v_platform;
    new.order_processor_fee_cents := 0;
    new.order_currency := coalesce(new.order_currency, new.currency, 'SZL');
    new.totals_computed_at := now();
    return new;
  end if;

  -- Legacy per-org plan snapshot: previous calculation, unchanged.
  v_platform_bps := coalesce((v_snap->>'platform_percent_bps')::integer, 0);
  v_processor_bps := coalesce((v_snap->>'processor_percent_bps')::integer, 0);
  v_processor_fixed := coalesce((v_snap->>'processor_fixed_cents')::integer, 0);
  v_min := (v_snap->>'min_platform_fee_cents')::integer;
  v_max := (v_snap->>'max_platform_fee_cents')::integer;
  v_payer := coalesce(new.fees_paid_by, (v_snap->>'fees_paid_by')::public.fee_payer, 'organizer'::public.fee_payer);

  select * into v_money
  from public.fn_compute_order_money(
    v_subtotal, v_adjustments, v_platform_bps, v_processor_bps, v_processor_fixed, v_min, v_max, v_payer
  );

  new.subtotal_cents := v_subtotal;
  new.item_count := v_count;
  new.total_cents := v_money.buyer_total_cents;
  new.platform_fee_cents := v_money.platform_fee_cents;
  new.processor_fee_cents := v_money.processor_fee_cents;
  new.organizer_net_cents := v_money.organizer_net_cents;
  new.currency := coalesce(new.currency, 'SZL');
  new.order_price_cents := v_subtotal + v_adjustments;
  new.order_platform_fee_cents := v_money.platform_fee_cents;
  new.order_processor_fee_cents := v_money.processor_fee_cents;
  new.order_currency := coalesce(new.order_currency, new.currency, 'SZL');
  new.totals_computed_at := now();
  return new;
end;
$function$;

-- ════════════════════════════════════════════════════════════════════════════
-- TICK-540 — promoter tiers, overrides and the change log
-- ════════════════════════════════════════════════════════════════════════════

create or replace function app.is_owner_admin(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select p_user is not null and exists (
    select 1 from public.admin_users au
    where au.user_id = p_user and au.active is true and au.role_tier::text = 'super_admin'
  );
$function$;

revoke all on function app.is_owner_admin(uuid) from public, anon, authenticated;
grant execute on function app.is_owner_admin(uuid) to service_role;

create table if not exists public.promoter_tiers (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name text not null check (length(btrim(name)) between 1 and 80),
  rank integer not null unique check (rank >= 0),
  pre_event_hold_bps integer not null check (pre_event_hold_bps between 0 and 10000),
  min_completed_events integer not null default 0 check (min_completed_events >= 0),
  min_lifetime_net_cents bigint not null default 0 check (min_lifetime_net_cents >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.promoter_tiers is
  'TICK-540: promoter tiers. A promoter is placed in the highest active tier whose thresholds it meets; pre_event_hold_bps of its ticket money is held until each event has taken place. First-time promoters are always held 100% regardless of tier. Change via admin_upsert_promoter_tier.';

-- Owner rule: every promoter is held 100% by default. All seeded tiers hold
-- 100% until the owner sets lower percentages for the higher tiers.
insert into public.promoter_tiers (key, name, rank, pre_event_hold_bps, min_completed_events, min_lifetime_net_cents)
values
  ('new', 'New promoter', 0, 10000, 0, 0),
  ('standard', 'Standard', 1, 10000, 1, 0),
  ('established', 'Established', 2, 10000, 3, 0),
  ('trusted', 'Trusted', 3, 10000, 10, 0)
on conflict (key) do nothing;

create table if not exists public.payout_hold_overrides (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  event_id uuid references public.events (id) on delete cascade,
  tier_id uuid references public.promoter_tiers (id) on delete restrict,
  hold_bps integer check (hold_bps between 0 and 10000),
  reason text not null check (length(btrim(reason)) between 3 and 500),
  set_by uuid not null references auth.users (id) on delete restrict,
  set_at timestamptz not null default clock_timestamp(),
  constraint payout_hold_overrides_event_hold_only check (event_id is null or tier_id is null),
  constraint payout_hold_overrides_has_value check (tier_id is not null or hold_bps is not null)
);

create unique index if not exists payout_hold_overrides_one_per_org
  on public.payout_hold_overrides (org_id) where event_id is null;
create unique index if not exists payout_hold_overrides_one_per_event
  on public.payout_hold_overrides (event_id) where event_id is not null;

comment on table public.payout_hold_overrides is
  'TICK-540: owner overrides. Promoter row (event_id null): tier and/or hold percentage. Event row: hold percentage for that event only. Written only by admin_set_payout_hold_override.';

create table if not exists public.payout_hold_change_log (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('tier_config', 'promoter_override', 'event_override', 'no_show')),
  org_id uuid,
  event_id uuid,
  tier_id uuid,
  actor_id uuid not null,
  changed_at timestamptz not null default clock_timestamp(),
  old_value jsonb,
  new_value jsonb,
  reason text
);

create index if not exists payout_hold_change_log_org_idx on public.payout_hold_change_log (org_id, changed_at desc);
create index if not exists payout_hold_change_log_event_idx on public.payout_hold_change_log (event_id, changed_at desc);

comment on table public.payout_hold_change_log is
  'TICK-540: append-only log of every tier change, payout-hold override and no-show marking (who, when, old value, new value).';

create or replace function app.payout_hold_change_log_append_only()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  raise exception 'payout_hold_change_log is append-only' using errcode = '42501';
end;
$function$;

drop trigger if exists payout_hold_change_log_append_only on public.payout_hold_change_log;
create trigger payout_hold_change_log_append_only
  before update or delete on public.payout_hold_change_log
  for each row execute function app.payout_hold_change_log_append_only();

create table if not exists public.payout_shortfalls (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  event_id uuid references public.events (id) on delete set null,
  order_id uuid,
  refund_id uuid not null unique references public.refunds (id) on delete cascade,
  refund_amount_cents integer not null check (refund_amount_cents >= 0),
  covered_cents integer not null check (covered_cents >= 0),
  shortfall_cents integer not null check (shortfall_cents > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  status text not null default 'open'
    check (status in ('open', 'owner_released', 'recovered', 'written_off', 'cancelled')),
  detected_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  resolved_by uuid references auth.users (id) on delete set null,
  resolution_note text
);

create index if not exists payout_shortfalls_open_idx on public.payout_shortfalls (status, detected_at desc);

comment on table public.payout_shortfalls is
  'TICK-540: refunds the promoter''s held funds did not cover. Such refunds are not sent automatically; the owner follows up here. Ticketiv''s own balance is never used automatically.';

-- Super-admin pages read these with the service role; no browser access.
alter table public.promoter_tiers enable row level security;
alter table public.payout_hold_overrides enable row level security;
alter table public.payout_hold_change_log enable row level security;
alter table public.payout_shortfalls enable row level security;

revoke all on table public.promoter_tiers from anon, authenticated;
revoke all on table public.payout_hold_overrides from anon, authenticated;
revoke all on table public.payout_hold_change_log from anon, authenticated;
revoke all on table public.payout_shortfalls from anon, authenticated;
-- Writes go through the RPCs below, even for the service role.
revoke insert, update, delete, truncate on table public.promoter_tiers from service_role;
revoke insert, update, delete, truncate on table public.payout_hold_overrides from service_role;
revoke insert, update, delete, truncate on table public.payout_hold_change_log from service_role;
revoke insert, update, delete, truncate on table public.payout_shortfalls from service_role;
grant select on table public.promoter_tiers to service_role;
grant select on table public.payout_hold_overrides to service_role;
grant select on table public.payout_hold_change_log to service_role;
grant select on table public.payout_shortfalls to service_role;

-- ── Track record and hold resolution ───────────────────────────────────────

-- Which event an order belongs to (orders have no event_id; every item of an
-- order is for one event).
create or replace function app.order_event_id(p_order uuid)
returns uuid
language sql
stable
security definer
set search_path to ''
as $function$
  select tt.event_id
  from public.order_items oi
  join public.ticket_types tt on tt.id = oi.ticket_type_id
  where oi.order_id = p_order
  order by oi.created_at
  limit 1;
$function$;

-- A promoter's track record: events that have taken place (not cancelled,
-- end time passed) with at least one paid order, and the net ticket money
-- (payment_net minus refunds) from those events.
create or replace function app.promoter_track_record(p_org uuid)
returns table (completed_events integer, lifetime_net_cents bigint)
language sql
stable
security definer
set search_path to ''
as $function$
  with completed as (
    select e.id
    from public.events e
    where e.org_id = p_org
      and e.cancelled_at is null
      and app.event_end_at(e.id) <= now()
      and exists (
        select 1
        from public.ticket_types tt
        join public.order_items oi on oi.ticket_type_id = tt.id
        join public.orders o on o.id = oi.order_id
        where tt.event_id = e.id
          and o.status = 'paid'::public.order_status
      )
  ),
  order_events as (
    select distinct oi.order_id, tt.event_id
    from public.order_items oi
    join public.ticket_types tt on tt.id = oi.ticket_type_id
    where tt.event_id in (select id from completed)
  )
  select
    (select count(*)::integer from completed),
    coalesce((
      select sum(case when le.type = 'payment_net' then le.amount_cents
                      when le.type in ('refund', 'reversal') then -le.amount_cents
                      else 0 end)
      from public.ledger_entries le
      join order_events oe on oe.order_id = le.order_id
      where le.org_id = p_org
    ), 0)::bigint;
$function$;

-- The tier a promoter is in, and why.
create or replace function app.promoter_payout_tier(p_org uuid)
returns table (
  tier_id uuid,
  tier_key text,
  tier_name text,
  tier_hold_bps integer,
  tier_source text,
  completed_events integer,
  lifetime_net_cents bigint,
  first_time boolean,
  override_hold_bps integer
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_record record;
  v_override public.payout_hold_overrides%rowtype;
  v_tier public.promoter_tiers%rowtype;
  v_source text;
begin
  select * into v_record from app.promoter_track_record(p_org);
  select * into v_override from public.payout_hold_overrides o where o.org_id = p_org and o.event_id is null;

  if v_override.tier_id is not null then
    select * into v_tier from public.promoter_tiers t where t.id = v_override.tier_id;
    v_source := 'owner_override';
  else
    select * into v_tier
    from public.promoter_tiers t
    where t.active is true
      and t.min_completed_events <= coalesce(v_record.completed_events, 0)
      and t.min_lifetime_net_cents <= coalesce(v_record.lifetime_net_cents, 0)
    order by t.rank desc
    limit 1;
    v_source := case when v_tier.id is null then 'none' else 'track_record' end;
  end if;

  return query select
    v_tier.id, v_tier.key, v_tier.name, v_tier.pre_event_hold_bps, v_source,
    coalesce(v_record.completed_events, 0), coalesce(v_record.lifetime_net_cents, 0)::bigint,
    coalesce(v_record.completed_events, 0) = 0,
    v_override.hold_bps;
end;
$function$;

-- How much of an event's ticket money is held from payout right now.
--   cancelled / no-show        → 100%, until the owner resolves it
--   event has taken place      → 0%
--   first-time promoter        → 100% (always; overrides cannot lower it)
--   owner event override       → its percentage
--   owner promoter override    → its percentage, else the tier it forces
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

  select * into v_tier from app.promoter_payout_tier(v_event.org_id);

  if v_tier.first_time then
    return query select 10000, 'first_time'::text, v_end;
    return;
  end if;

  select o.hold_bps into v_event_override
  from public.payout_hold_overrides o
  where o.event_id = p_event;
  if v_event_override is not null then
    return query select v_event_override, 'event_override'::text, v_end;
    return;
  end if;

  if v_tier.override_hold_bps is not null then
    return query select v_tier.override_hold_bps, 'promoter_override'::text, v_end;
    return;
  end if;

  if v_tier.tier_id is not null then
    return query select v_tier.tier_hold_bps,
      case when v_tier.tier_source = 'owner_override' then 'tier_override' else 'tier' end, v_end;
    return;
  end if;

  return query select 10000, 'default'::text, v_end;
end;
$function$;

-- Per-event holds for one promoter: the event's net ticket money still with
-- Ticketiv (payment_net minus refunds), and the part of it that is held.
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
  )
  select en.event_id, e.title, en.net_cents, h.hold_bps, h.source, h.releases_at,
         -- Round up: a held cent is never paid out early.
         ceil(greatest(en.net_cents, 0)::numeric * h.hold_bps / 10000)::bigint
  from event_net en
  join public.events e on e.id = en.event_id
  cross join lateral app.event_payout_hold(en.event_id) h;
$function$;

revoke all on function app.order_event_id(uuid) from public, anon, authenticated;
revoke all on function app.promoter_track_record(uuid) from public, anon, authenticated;
revoke all on function app.promoter_payout_tier(uuid) from public, anon, authenticated;
revoke all on function app.event_payout_hold(uuid) from public, anon, authenticated;
revoke all on function app.org_payout_holds(uuid) from public, anon, authenticated;
revoke all on function app.payout_hold_change_log_append_only() from public, anon, authenticated;

-- ── Finance summary and payout request ─────────────────────────────────────
-- Same as the baseline, plus TICK-540 holds:
--   available = least(settled_net, net - held) - refunds - committed payouts
-- pending_settlement keeps its meaning (captured but inside the settlement
-- window, ignoring holds); payout_hold_cents and payout_holds are new keys.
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
  v_settlement_hold_days integer := 4;
  v_settlement_cutoff timestamptz := now() - make_interval(days => v_settlement_hold_days);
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

  -- TICK-540 holds are not date-scoped either: they reserve current money.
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
    'settlement_hold_days', v_settlement_hold_days,
    'settlement_cutoff', v_settlement_cutoff
  );
end;
$function$;

create or replace function public.fn_request_payout_unchecked(p_org_id uuid, p_amount_cents integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_currency text;
  v_provider text;
  v_available integer;
  v_available_before_holds integer;
  v_captured_available integer;
  v_pending_settlement integer;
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
  -- spend the same unheld balance.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payout:' || p_org_id::text, 0));

  if exists (
    select 1 from public.payouts
    where org_id = p_org_id and status in ('requested', 'processing')
  ) then
    raise exception 'payout_in_progress' using errcode = 'P0001';
  end if;

  v_summary := public.fn_org_finance_summary(p_org_id, null, null);
  v_available := coalesce((v_summary->>'available_cents')::integer, 0);
  v_available_before_holds := coalesce((v_summary->>'available_before_holds_cents')::integer, v_available);
  v_captured_available := coalesce((v_summary->>'captured_available_cents')::integer, v_available);
  v_pending_settlement := coalesce((v_summary->>'pending_settlement_cents')::integer, 0);
  v_held := coalesce((v_summary->>'payout_hold_cents')::bigint, 0);
  v_currency := v_summary->>'currency';

  if p_amount_cents > v_available then
    if p_amount_cents <= v_available_before_holds then
      raise exception 'funds_held_until_event' using errcode = 'P0001';
    end if;

    if p_amount_cents <= v_captured_available then
      raise exception 'funds_pending_settlement' using errcode = 'P0001';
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
      'settlement_hold_days', coalesce((v_summary->>'settlement_hold_days')::integer, 4)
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

-- Only the claimed-account wrappers (fn_org_finance_summary, fn_request_payout)
-- are browser-callable; keep the unchecked bodies service-role only.
revoke all on function public.fn_org_finance_summary_unchecked(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.fn_request_payout_unchecked(uuid, integer) from public, anon, authenticated;
grant execute on function public.fn_org_finance_summary_unchecked(uuid, timestamptz, timestamptz) to service_role;
grant execute on function public.fn_request_payout_unchecked(uuid, integer) to service_role;

-- ── Owner writers ──────────────────────────────────────────────────────────

create or replace function public.admin_upsert_promoter_tier(
  p_key text,
  p_name text,
  p_rank integer,
  p_pre_event_hold_bps integer,
  p_min_completed_events integer,
  p_min_lifetime_net_cents bigint,
  p_active boolean,
  p_reason text,
  p_actor_id uuid
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_old public.promoter_tiers%rowtype;
  v_new public.promoter_tiers%rowtype;
begin
  if not app.is_owner_admin(p_actor_id) then
    raise exception 'Only the owner (super admin) can change promoter tiers' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'A reason is required';
  end if;
  if p_key is null or p_key !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'Tier key must be lower-case letters, digits or underscores';
  end if;
  if p_pre_event_hold_bps is null or p_pre_event_hold_bps < 0 or p_pre_event_hold_bps > 10000 then
    raise exception 'Hold must be between 0%% and 100%%';
  end if;
  if p_key = 'new' and p_pre_event_hold_bps <> 10000 then
    raise exception 'The new-promoter tier always holds 100%% (first-time promoters)';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('promoter_tiers', 0));

  select * into v_old from public.promoter_tiers t where t.key = p_key for update;

  if v_old.id is null then
    insert into public.promoter_tiers (
      key, name, rank, pre_event_hold_bps, min_completed_events, min_lifetime_net_cents, active, updated_by
    )
    values (
      p_key, btrim(p_name), p_rank, p_pre_event_hold_bps, coalesce(p_min_completed_events, 0),
      coalesce(p_min_lifetime_net_cents, 0), coalesce(p_active, true), p_actor_id
    )
    returning * into v_new;
  else
    update public.promoter_tiers t
    set name = btrim(p_name),
        rank = p_rank,
        pre_event_hold_bps = p_pre_event_hold_bps,
        min_completed_events = coalesce(p_min_completed_events, 0),
        min_lifetime_net_cents = coalesce(p_min_lifetime_net_cents, 0),
        active = coalesce(p_active, true),
        updated_at = clock_timestamp(),
        updated_by = p_actor_id
    where t.id = v_old.id
    returning * into v_new;
  end if;

  insert into public.payout_hold_change_log (kind, tier_id, actor_id, old_value, new_value, reason)
  values (
    'tier_config', v_new.id, p_actor_id,
    case when v_old.id is null then null else to_jsonb(v_old) - 'updated_at' - 'created_at' end,
    to_jsonb(v_new) - 'updated_at' - 'created_at',
    btrim(p_reason)
  );

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    null, p_actor_id, 'promoter_tiers', v_new.id::text,
    case when v_old.id is null then 'insert'::public.audit_action else 'update'::public.audit_action end,
    jsonb_build_object(
      'business_action', 'set_promoter_tier',
      'previous', case when v_old.id is null then null else to_jsonb(v_old) end,
      'next', to_jsonb(v_new),
      'reason', btrim(p_reason)
    )
  );

  return v_new.id;
end;
$function$;

-- Set or clear (tier and hold both null) an owner override, for a promoter
-- (p_event_id null) or a single event (p_org_id is then taken from the event).
create or replace function public.admin_set_payout_hold_override(
  p_org_id uuid,
  p_event_id uuid,
  p_tier_id uuid,
  p_hold_bps integer,
  p_reason text,
  p_actor_id uuid
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_org uuid := p_org_id;
  v_old public.payout_hold_overrides%rowtype;
  v_new public.payout_hold_overrides%rowtype;
  v_kind text := case when p_event_id is null then 'promoter_override' else 'event_override' end;
begin
  if not app.is_owner_admin(p_actor_id) then
    raise exception 'Only the owner (super admin) can override payout holds' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'A reason is required';
  end if;
  if p_hold_bps is not null and (p_hold_bps < 0 or p_hold_bps > 10000) then
    raise exception 'Hold must be between 0%% and 100%%';
  end if;

  if p_event_id is not null then
    if p_tier_id is not null then
      raise exception 'An event override sets a hold percentage, not a tier';
    end if;
    select e.org_id into v_org from public.events e where e.id = p_event_id;
    if v_org is null then
      raise exception 'Event not found';
    end if;
    if p_org_id is not null and p_org_id <> v_org then
      raise exception 'Event does not belong to that promoter';
    end if;
  else
    if v_org is null or not exists (select 1 from public.organizations o where o.id = v_org) then
      raise exception 'Promoter not found';
    end if;
  end if;

  if p_tier_id is not null and not exists (select 1 from public.promoter_tiers t where t.id = p_tier_id) then
    raise exception 'Tier not found';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payout:' || v_org::text, 0));

  if p_event_id is null then
    select * into v_old from public.payout_hold_overrides o where o.org_id = v_org and o.event_id is null for update;
  else
    select * into v_old from public.payout_hold_overrides o where o.event_id = p_event_id for update;
  end if;

  if v_old.id is not null then
    delete from public.payout_hold_overrides o where o.id = v_old.id;
  end if;

  if p_tier_id is not null or p_hold_bps is not null then
    insert into public.payout_hold_overrides (org_id, event_id, tier_id, hold_bps, reason, set_by)
    values (v_org, p_event_id, p_tier_id, p_hold_bps, btrim(p_reason), p_actor_id)
    returning * into v_new;
  end if;

  insert into public.payout_hold_change_log (kind, org_id, event_id, tier_id, actor_id, old_value, new_value, reason)
  values (
    v_kind, v_org, p_event_id, coalesce(p_tier_id, v_old.tier_id), p_actor_id,
    case when v_old.id is null then null
         else jsonb_build_object('tier_id', v_old.tier_id, 'hold_bps', v_old.hold_bps,
                                 'set_by', v_old.set_by, 'set_at', v_old.set_at, 'reason', v_old.reason) end,
    case when v_new.id is null then null
         else jsonb_build_object('tier_id', v_new.tier_id, 'hold_bps', v_new.hold_bps) end,
    btrim(p_reason)
  );

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    v_org, p_actor_id, 'payout_hold_overrides', coalesce(v_new.id, v_old.id, v_org)::text,
    case when v_new.id is null then 'delete'::public.audit_action
         when v_old.id is null then 'insert'::public.audit_action
         else 'update'::public.audit_action end,
    jsonb_build_object(
      'business_action', 'set_payout_hold_override',
      'scope', v_kind,
      'event_id', p_event_id,
      'previous', case when v_old.id is null then null else jsonb_build_object('tier_id', v_old.tier_id, 'hold_bps', v_old.hold_bps) end,
      'next', case when v_new.id is null then null else jsonb_build_object('tier_id', v_new.tier_id, 'hold_bps', v_new.hold_bps) end,
      'reason', btrim(p_reason)
    )
  );

  return coalesce(v_new.id, v_old.id);
end;
$function$;

-- The owner marks an event that did not take place. It is then treated as
-- cancelled: 100% held, fans refunded at face value.
create or replace function public.admin_mark_event_no_show(
  p_event_id uuid,
  p_reason text,
  p_actor_id uuid
)
returns timestamptz
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_event public.events%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if not app.is_owner_admin(p_actor_id) then
    raise exception 'Only the owner (super admin) can mark a no-show' using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 3 then
    raise exception 'A reason is required';
  end if;

  select * into v_event from public.events e where e.id = p_event_id for update;
  if v_event.id is null then
    raise exception 'Event not found';
  end if;
  if v_event.cancelled_at is not null then
    raise exception 'Event is already cancelled';
  end if;
  if v_event.status::text = 'draft' then
    raise exception 'A draft event cannot be a no-show';
  end if;

  update public.events e
  set cancelled_at = v_now,
      cancelled_by = p_actor_id,
      cancellation_reason = 'no_show: ' || btrim(p_reason),
      updated_at = v_now
  where e.id = p_event_id;

  insert into public.payout_hold_change_log (kind, org_id, event_id, actor_id, old_value, new_value, reason)
  values (
    'no_show', v_event.org_id, p_event_id, p_actor_id,
    jsonb_build_object('status', v_event.status, 'cancelled_at', null),
    jsonb_build_object('status', v_event.status, 'cancelled_at', v_now, 'no_show', true),
    btrim(p_reason)
  );

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    v_event.org_id, p_actor_id, 'events', p_event_id::text, 'update'::public.audit_action,
    jsonb_build_object('business_action', 'mark_event_no_show', 'reason', btrim(p_reason), 'cancelled_at', v_now)
  );

  return v_now;
end;
$function$;

-- ── Refund funding ─────────────────────────────────────────────────────────
-- Called by the refund dispatcher (service role) before a requested refund is
-- sent to a provider or marked for manual completion.
--
--   · The refund may not exceed the order's remaining face value (the ticket
--     price after discounts); the Ticketiv fee is never refunded.
--   · Cover = the promoter's money Ticketiv still holds: all payment_net,
--     minus processed refunds, minus refunds already being processed, minus
--     payouts requested / processing / paid. The refund's own event is drawn
--     on first (reported as covered_from_event_cents).
--   · No shortfall → ok. A previously open shortfall for this refund is closed.
--   · Shortfall → recorded in payout_shortfalls (open) and ok = false, unless
--     p_owner_release_by is an active super admin: then the row is marked
--     owner_released and ok = true. Nothing is taken from Ticketiv's balance
--     without that explicit owner decision.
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
  v_other_refunds bigint;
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

  -- Face value cap: what the buyer paid for the tickets themselves.
  v_face_value := greatest(coalesce(v_order.order_price_cents, v_order.subtotal_cents, v_order.total_cents, 0), 0);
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

  v_cover := greatest(v_net - v_refunded - v_in_flight - v_payouts, 0);

  select coalesce(h.event_net_cents, 0) into v_event_funds
  from app.org_payout_holds(v_order.org_id) h
  where h.event_id = v_event;
  v_event_funds := greatest(coalesce(v_event_funds, 0), 0);

  v_covered := least(v_refund.amount_cents, v_cover);
  v_shortfall := v_refund.amount_cents - v_covered;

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
        v_order.org_id, v_event, v_order.id, v_refund.id, v_refund.amount_cents, v_covered, v_shortfall,
        v_refund.currency,
        case when v_release then 'owner_released' else 'open' end,
        case when v_release then p_owner_release_by else null end,
        case when v_release then 'Owner released the refund; shortfall to recover from the promoter.' else null end
      );
    else
      update public.payout_shortfalls s
      set refund_amount_cents = v_refund.amount_cents,
          covered_cents = v_covered,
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
                           'refund_id', v_refund.id, 'shortfall_cents', v_shortfall, 'covered_cents', v_covered)
      );
    end if;
  end if;

  return jsonb_build_object(
    'ok', v_shortfall <= 0 or v_release,
    'refund_id', v_refund.id,
    'org_id', v_order.org_id,
    'event_id', v_event,
    'currency', v_refund.currency,
    'refund_amount_cents', v_refund.amount_cents,
    'face_value_remaining_cents', greatest(v_face_value - v_other_refunds, 0),
    'promoter_funds_cents', v_cover,
    'covered_from_event_cents', least(v_covered, v_event_funds),
    'covered_from_other_cents', v_covered - least(v_covered, v_event_funds),
    'covered_cents', v_covered,
    'shortfall_cents', greatest(v_shortfall, 0),
    'owner_released', v_release
  );
end;
$function$;

create or replace function public.admin_resolve_payout_shortfall(
  p_shortfall_id uuid,
  p_status text,
  p_note text,
  p_actor_id uuid
)
returns public.payout_shortfalls
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_row public.payout_shortfalls%rowtype;
  v_old_status text;
begin
  if not app.is_owner_admin(p_actor_id) then
    raise exception 'Only the owner (super admin) can resolve shortfalls' using errcode = '42501';
  end if;
  if p_status not in ('recovered', 'written_off', 'cancelled', 'open') then
    raise exception 'Invalid shortfall status: %', p_status;
  end if;
  if p_note is null or length(btrim(p_note)) < 3 then
    raise exception 'A note is required';
  end if;

  select * into v_row from public.payout_shortfalls s where s.id = p_shortfall_id for update;
  if v_row.id is null then
    raise exception 'Shortfall not found';
  end if;
  v_old_status := v_row.status;

  update public.payout_shortfalls s
  set status = p_status,
      resolved_by = p_actor_id,
      resolution_note = coalesce(s.resolution_note || E'\n', '') || btrim(p_note),
      updated_at = clock_timestamp()
  where s.id = p_shortfall_id
  returning * into v_row;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    v_row.org_id, p_actor_id, 'payout_shortfalls', v_row.id::text, 'update'::public.audit_action,
    jsonb_build_object('business_action', 'resolve_payout_shortfall',
                       'previous_status', v_old_status, 'next_status', p_status, 'note', btrim(p_note))
  );

  return v_row;
end;
$function$;

-- Read model for the super-admin payout-holds screen: one promoter's tier,
-- track record, overrides and per-event holds.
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
    ), '[]'::jsonb)
  );
$function$;

revoke all on function public.admin_upsert_promoter_tier(text, text, integer, integer, integer, bigint, boolean, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_set_payout_hold_override(uuid, uuid, uuid, integer, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_mark_event_no_show(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.fn_refund_funding_check(uuid, uuid) from public, anon, authenticated;
revoke all on function public.admin_resolve_payout_shortfall(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_promoter_payout_profile(uuid) from public, anon, authenticated;

grant execute on function public.admin_upsert_promoter_tier(text, text, integer, integer, integer, bigint, boolean, text, uuid) to service_role;
grant execute on function public.admin_set_payout_hold_override(uuid, uuid, uuid, integer, text, uuid) to service_role;
grant execute on function public.admin_mark_event_no_show(uuid, text, uuid) to service_role;
grant execute on function public.fn_refund_funding_check(uuid, uuid) to service_role;
grant execute on function public.admin_resolve_payout_shortfall(uuid, text, text, uuid) to service_role;
grant execute on function public.admin_promoter_payout_profile(uuid) to service_role;
