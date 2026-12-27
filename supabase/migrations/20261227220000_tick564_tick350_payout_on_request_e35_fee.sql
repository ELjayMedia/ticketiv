-- TICK-564 / TICK-556 and TICK-350 — payouts on request, no wait after the
-- show, and the E35 payout fee (owner decisions, Lethu, 27 Dec 2026).
--
-- 1. No settlement wait by default. A show's money becomes payable as soon
--    as the show has ended (app.org_settlement_hold_days default 4 → 0).
--    Money for shows that haven't happened yet stays held, and cancelled or
--    no-show events stay on the refund path, exactly as before. The owner's
--    per-organiser override (admin_set_settlement_wait_override, 0–60 days)
--    still works and is still logged, so a wait can be put back for one
--    promoter, or for everyone later, without a code change.
--
-- 2. A flat payout fee per payout (E35 at launch), kept in a versioned
--    setting the super admin can change (admin_set_payout_fee), like the
--    platform fee. Each payout snapshots the fee in force when it is
--    requested (payouts.payout_fee_cents), and net_amount_cents is what is
--    sent to the organiser. The organiser's balance goes down by the amount
--    requested (amount_cents, unchanged), so finance summaries and holds
--    keep working as they are. Existing payouts keep a fee of 0.
--
-- 3. fn_request_payout_unchecked snapshots the fee and refuses a payout that
--    is not more than the fee (amount_below_payout_fee).
--
-- Additive only: no column is dropped, no existing payout changes.

-- ── 1. No wait after the show by default ───────────────────────────────────
create or replace function app.org_settlement_hold_days(p_org uuid)
returns integer
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    (select o.settlement_hold_days from public.payout_settlement_overrides o where o.org_id = p_org),
    0
  );
$function$;

revoke all on function app.org_settlement_hold_days(uuid) from public, anon, authenticated;
grant execute on function app.org_settlement_hold_days(uuid) to service_role;

-- ── 2. Payout fee setting ──────────────────────────────────────────────────
create table if not exists public.payout_fee_settings (
  id uuid primary key default gen_random_uuid(),
  fee_cents integer not null check (fee_cents between 0 and 100000),
  currency text not null default 'SZL' check (currency ~ '^[A-Z]{3}$'),
  active boolean not null default true,
  effective_from timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.payout_fee_settings is
  'Flat fee Ticketiv takes from each organiser payout (E35 at launch, TICK-350). Versioned: one active row; change via admin_set_payout_fee. Each payout snapshots it in payouts.payout_fee_cents.';

create unique index if not exists payout_fee_settings_one_active
  on public.payout_fee_settings (active)
  where active;

alter table public.payout_fee_settings enable row level security;

-- Not secret: organisers see it before they request a payout.
drop policy if exists "payout_fee_settings_read" on public.payout_fee_settings;
create policy "payout_fee_settings_read"
  on public.payout_fee_settings
  for select
  to authenticated
  using (true);

revoke insert, update, delete, truncate on table public.payout_fee_settings from anon, authenticated;

insert into public.payout_fee_settings (fee_cents, currency, active)
select 3500, 'SZL', true
where not exists (select 1 from public.payout_fee_settings);

create or replace function app.current_payout_fee_cents()
returns integer
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    (select s.fee_cents from public.payout_fee_settings s
      where s.active is true
      order by s.effective_from desc, s.created_at desc
      limit 1),
    0
  );
$function$;

revoke all on function app.current_payout_fee_cents() from public, anon, authenticated;
grant execute on function app.current_payout_fee_cents() to service_role;

create or replace function public.admin_set_payout_fee(
  p_fee_cents integer,
  p_actor_id uuid
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_previous public.payout_fee_settings%rowtype;
  v_new_id uuid;
  v_now timestamptz := clock_timestamp();
begin
  if p_actor_id is null then
    raise exception 'Admin actor is required';
  end if;
  if p_fee_cents is null or p_fee_cents < 0 or p_fee_cents > 100000 then
    raise exception 'Payout fee must be between 0 and 1000.00';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('payout_fee_settings', 0));

  select * into v_previous
  from public.payout_fee_settings
  where active is true
  order by effective_from desc, created_at desc
  limit 1
  for update;

  if v_previous.id is not null then
    update public.payout_fee_settings set active = false where id = v_previous.id;
  end if;

  insert into public.payout_fee_settings (fee_cents, currency, active, effective_from, created_by)
  values (p_fee_cents, coalesce(v_previous.currency, 'SZL'), true, v_now, p_actor_id)
  returning id into v_new_id;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    null,
    p_actor_id,
    'payout_fee_settings',
    v_new_id::text,
    case when v_previous.id is null then 'insert'::public.audit_action else 'update'::public.audit_action end,
    jsonb_build_object(
      'business_action', 'set_payout_fee',
      'previous_setting_id', v_previous.id,
      'new_setting_id', v_new_id,
      'effective_from', v_now,
      'previous', case when v_previous.id is null then null else jsonb_build_object(
        'fee_cents', v_previous.fee_cents,
        'currency', v_previous.currency
      ) end,
      'next', jsonb_build_object(
        'fee_cents', p_fee_cents,
        'currency', coalesce(v_previous.currency, 'SZL')
      )
    )
  );

  return v_new_id;
end;
$function$;

revoke all on function public.admin_set_payout_fee(integer, uuid) from public;
revoke all on function public.admin_set_payout_fee(integer, uuid) from anon, authenticated;
grant execute on function public.admin_set_payout_fee(integer, uuid) to service_role;

-- ── 3. Fee and net on each payout ──────────────────────────────────────────
alter table public.payouts
  add column if not exists payout_fee_cents integer not null default 0;

alter table public.payouts
  drop constraint if exists payouts_payout_fee_cents_check;
alter table public.payouts
  add constraint payouts_payout_fee_cents_check check (payout_fee_cents >= 0 and payout_fee_cents <= amount_cents);

alter table public.payouts
  add column if not exists net_amount_cents integer generated always as (amount_cents - payout_fee_cents) stored;

comment on column public.payouts.payout_fee_cents is 'Flat payout fee in force when the payout was requested (TICK-350). Kept by Ticketiv.';
comment on column public.payouts.net_amount_cents is 'What is sent to the organiser: amount_cents - payout_fee_cents.';

-- ── 4. Payout request snapshots the fee ────────────────────────────────────
-- Same as 20261223100000, plus the fee: refused when the amount is not more
-- than the fee, recorded on the payout, in the audit entry and in the reply.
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
  v_fee integer;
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

  -- TICK-350: the flat payout fee (E35 at launch) comes off each payout.
  -- The organiser's balance goes down by the amount requested; they receive
  -- that amount less the fee, and Ticketiv keeps the fee. Checked after the
  -- balance checks so a held or waiting balance still says why.
  v_fee := app.current_payout_fee_cents();
  if p_amount_cents <= v_fee then
    raise exception 'amount_below_payout_fee' using errcode = 'P0001';
  end if;

  insert into public.payouts (org_id, amount_cents, payout_fee_cents, currency, provider, status)
  values (p_org_id, p_amount_cents, v_fee, v_currency, v_provider, 'requested')
  returning id into v_payout_id;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    p_org_id, v_actor, 'payouts', v_payout_id::text, 'insert',
    jsonb_build_object(
      'amount_cents', p_amount_cents,
      'payout_fee_cents', v_fee,
      'net_amount_cents', p_amount_cents - v_fee,
      'currency', v_currency,
      'status', 'requested',
      'provider', v_provider,
      'settled_available_cents', v_available,
      'captured_available_cents', v_captured_available,
      'pending_settlement_cents', v_pending_settlement,
      'payout_hold_cents', v_held,
      'settlement_hold_days', coalesce((v_summary->>'settlement_hold_days')::integer, 0),
      'settlement_basis', 'event_end'
    )
  );

  return jsonb_build_object(
    'payout_id', v_payout_id,
    'status', 'requested',
    'amount_cents', p_amount_cents,
    'payout_fee_cents', v_fee,
    'net_amount_cents', p_amount_cents - v_fee,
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
