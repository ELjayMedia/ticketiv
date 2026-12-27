-- TICK-546 follow-up: never take money for a seat that is no longer there.
--
-- Lethu's decision (27 Dec 2026): a fan should see that a show is sold out
-- and should not be charged in the first place. Where money still arrives
-- for a show that has no room, hold it for a refund instead of issuing a
-- ticket over the venue's licensed capacity.
--
-- Before this, a checkout held its seats for 10 minutes. A MoMo or DeltaPay
-- payment can take longer than that to be approved, and neither rail lets
-- us cancel a request once it is sent (MTN's Collections API has no cancel
-- for request-to-pay; MTN times the prompt out itself). Once the hold ran
-- out the seats were sold to someone else, and a late approval then issued
-- tickets above the ticket type quota, and so above events.licensed_capacity
-- (TICK-535), because fn_complete_order_payment never checked the quota.
--
-- Three changes:
--
--   1. Starting a payment keeps the seats held while the fan pays. Inserting
--      a pending payment attempt extends the order's hold to cover the
--      payment window: 15 minutes, or a DeltaPay session's own expiry, at
--      most 60 minutes. Every availability count already treats a pending
--      order with a running hold as taken, so other buyers see the show as
--      sold out instead of paying for the same seat.
--
--   2. A payment cannot start for a lapsed hold whose seats have gone. The
--      attempt insert is refused with sold_out_before_payment, so the fan is
--      never prompted for money. If the seats are still free, the hold is
--      renewed and the payment goes ahead.
--
--   3. If money still arrives after the hold lapsed and the seats are gone,
--      fn_complete_order_payment records the payment (it is real money) but
--      issues no ticket and credits nothing to the organiser. The order is
--      closed, its items are revoked, and the payment is listed in
--      public.payment_refund_reviews for a manual refund. A replay of the
--      same payment returns the same result instead of erroring.

-- ---------------------------------------------------------------------------
-- Room check shared by the attempt trigger and payment completion.
-- ---------------------------------------------------------------------------
create or replace function app.order_fits_quota(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_channel public.sales_channel;
  r record;
  v_reserved integer;
  v_channel_quota integer;
begin
  select o.channel into v_channel from public.orders o where o.id = p_order_id;

  -- Lock the ticket types in id order, as checkout does, so a late payment
  -- and a new checkout cannot both take the last seat.
  perform 1 from public.ticket_types tt
   where tt.id in (select oi.ticket_type_id from public.order_items oi
                    where oi.order_id = p_order_id and oi.status = 'pending')
   order by tt.id
   for update;

  for r in
    select oi.ticket_type_id, count(*)::integer as qty, tt.quota
      from public.order_items oi
      join public.ticket_types tt on tt.id = oi.ticket_type_id
     where oi.order_id = p_order_id and oi.status = 'pending'
     group by oi.ticket_type_id, tt.quota
  loop
    -- Same counting rule as checkout and fn_ticket_type_remaining, leaving
    -- this order out.
    select count(*)::integer into v_reserved
      from public.order_items oi
      join public.orders o on o.id = oi.order_id
     where oi.ticket_type_id = r.ticket_type_id
       and oi.order_id <> p_order_id
       and oi.status in ('pending', 'issued', 'transferred', 'checked_in')
       and (o.status = 'paid'
            or (o.status = 'pending' and (o.hold_expires_at is null or o.hold_expires_at > now())));

    if r.quota is not null and r.quota >= 0 and v_reserved + r.qty > r.quota then
      return false;
    end if;

    if v_channel = 'online'::public.sales_channel then
      select c.quota into v_channel_quota
        from public.ticket_type_channels c
       where c.ticket_type_id = r.ticket_type_id and c.channel = 'online'::public.sales_channel;
      if v_channel_quota is not null and v_channel_quota >= 0 then
        select count(*)::integer into v_reserved
          from public.order_items oi
          join public.orders o on o.id = oi.order_id
         where oi.ticket_type_id = r.ticket_type_id
           and oi.order_id <> p_order_id
           and o.channel = 'online'::public.sales_channel
           and oi.status in ('pending', 'issued', 'transferred', 'checked_in')
           and (o.status = 'paid'
                or (o.status = 'pending' and (o.hold_expires_at is null or o.hold_expires_at > now())));
        if v_reserved + r.qty > v_channel_quota then
          return false;
        end if;
      end if;
    end if;
  end loop;

  return true;
end;
$function$;

revoke all on function app.order_fits_quota(uuid) from public, anon, authenticated;

comment on function app.order_fits_quota(uuid) is
  'TICK-546: true when the order''s pending items still fit every ticket type (and online channel) quota, counting other orders the way checkout does. Locks the ticket types.';

-- ---------------------------------------------------------------------------
-- 1 and 2: keep the seats held while the fan pays.
-- ---------------------------------------------------------------------------
create or replace function app.hold_seats_for_payment_attempt()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_order public.orders%rowtype;
  v_until timestamptz;
  v_provider_expiry timestamptz;
begin
  if new.status is distinct from 'pending' or new.provider not in ('momo', 'deltapay', 'paystack') then
    return new;
  end if;

  -- The payment window runs from when the attempt started. A backdated row
  -- (an import or a test) whose window has already closed changes nothing.
  v_until := least(coalesce(new.created_at, now()), now()) + interval '15 minutes';
  if v_until <= now() then
    return new;
  end if;

  select * into v_order from public.orders o where o.id = new.order_id for update;
  -- Resale orders move an existing ticket and hold no seat of their own.
  if not found or v_order.status <> 'pending' or v_order.hold_expires_at is null
     or v_order.channel = 'reseller'::public.sales_channel then
    return new;
  end if;

  -- A DeltaPay hosted session states when it expires; hold until then, but
  -- never for more than an hour.
  begin
    v_provider_expiry := (new.payload -> 'provider' ->> 'expires_at')::timestamptz;
  exception when others then
    v_provider_expiry := null;
  end;
  if v_provider_expiry is not null and v_provider_expiry > v_until then
    v_until := least(v_provider_expiry, now() + interval '60 minutes');
  end if;

  if v_order.hold_expires_at <= now() and not app.order_fits_quota(v_order.id) then
    raise exception 'sold_out_before_payment'
      using errcode = 'P0001',
            detail = 'The checkout hold ran out and its seats were sold to someone else.';
  end if;

  if v_order.hold_expires_at < v_until then
    update public.orders o set hold_expires_at = v_until where o.id = v_order.id;
  end if;

  return new;
end;
$function$;

revoke all on function app.hold_seats_for_payment_attempt() from public, anon, authenticated;

drop trigger if exists payment_attempts_hold_seats on public.payment_attempts;
create trigger payment_attempts_hold_seats
  before insert on public.payment_attempts
  for each row execute function app.hold_seats_for_payment_attempt();

-- ---------------------------------------------------------------------------
-- 3: payments that arrive for a show with no room left.
-- ---------------------------------------------------------------------------
create table if not exists public.payment_refund_reviews (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  payment_id uuid not null references public.payments(id) on delete restrict,
  provider text not null,
  amount_cents integer not null check (amount_cents >= 0),
  currency text not null,
  reason text not null default 'sold_out_after_hold',
  status text not null default 'refund_needed'
    check (status in ('refund_needed', 'refunded', 'dismissed')),
  note text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  unique (payment_id)
);

comment on table public.payment_refund_reviews is
  'TICK-546: money collected for an order that could not be issued (the show had no room left when a late payment arrived). Each row needs a manual refund. No ledger entry is written for these payments.';

alter table public.payment_refund_reviews enable row level security;
revoke all on table public.payment_refund_reviews from anon, authenticated;
grant select, insert, update on table public.payment_refund_reviews to service_role;

create or replace function public.fn_complete_order_payment(
  p_order_id uuid,
  p_provider text,
  p_ext_payment_id text,
  p_amount_cents integer default null::integer,
  p_currency text default null::text,
  p_payload jsonb default '{}'::jsonb
)
returns table (completed_order_id uuid, completed_payment_id uuid, already_completed boolean, issued_item_count integer)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_order    public.orders%rowtype;
  v_payment  public.payments%rowtype;
  v_platform integer;
  v_gross    integer;
  v_net      integer;
  v_issued   integer := 0;
  v_review   public.payment_refund_reviews%rowtype;
begin
  if p_order_id is null then
    raise exception 'order_id_required' using errcode = 'P0001';
  end if;
  if coalesce(trim(p_ext_payment_id), '') = '' then
    raise exception 'provider_reference_required' using errcode = 'P0001';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_order.status = 'paid' then
    select * into v_payment from public.payments p
    where p.order_id = v_order.id and p.status = 'succeeded'
    order by p.created_at desc limit 1;

    select count(*)::integer into v_issued
    from public.order_items oi where oi.order_id = v_order.id and oi.status = 'issued';

    return query select v_order.id, v_payment.id, true, v_issued;
    return;
  end if;

  -- A replay of a payment already held for refund (TICK-546): same answer.
  if v_order.status = 'failed' then
    select r.* into v_review
      from public.payment_refund_reviews r
      join public.payments p on p.id = r.payment_id
     where r.order_id = v_order.id and p.provider = p_provider and p.ext_payment_id = p_ext_payment_id;
    if found then
      return query select v_order.id, v_review.payment_id, true, 0;
      return;
    end if;
  end if;

  if v_order.status <> 'pending' then
    raise exception 'order_not_payable_from_status_%', v_order.status using errcode = 'P0001';
  end if;

  if p_amount_cents is not null and p_amount_cents <> v_order.total_cents then
    raise exception 'amount_mismatch_expected_%_got_%', v_order.total_cents, p_amount_cents using errcode = 'P0001';
  end if;
  if p_currency is not null and upper(p_currency) <> upper(v_order.currency) then
    raise exception 'currency_mismatch_expected_%_got_%', v_order.currency, p_currency using errcode = 'P0001';
  end if;

  insert into public.payments (order_id, provider, amount_cents, currency, ext_payment_id, payload, status, channel)
  values (v_order.id, p_provider, v_order.total_cents, v_order.currency,
          p_ext_payment_id, coalesce(p_payload, '{}'::jsonb), 'succeeded', 'online')
  on conflict (provider, ext_payment_id) where ext_payment_id is not null
  do update set status = 'succeeded', payload = excluded.payload
  returning * into v_payment;

  if v_payment.order_id <> v_order.id then
    raise exception 'payment_reference_belongs_to_order_%', v_payment.order_id using errcode = 'P0001';
  end if;

  update public.payment_attempts pa
  set status = 'succeeded', payment_id = v_payment.id
  where pa.order_id = v_order.id and pa.provider = p_provider and pa.status = 'pending';

  -- TICK-546: the hold ran out before the money arrived. Its seats were no
  -- longer counted as taken, so check they are still free before issuing.
  -- When they are not, issue nothing, credit nothing, and hold the money for
  -- a refund rather than go over the ticket quota and licensed capacity.
  if v_order.hold_expires_at is not null and v_order.hold_expires_at <= now()
     and v_order.channel is distinct from 'reseller'::public.sales_channel
     and not app.order_fits_quota(v_order.id) then
    update public.order_items oi set status = 'revoked'
    where oi.order_id = v_order.id and oi.status = 'pending';

    update public.orders o set status = 'failed' where o.id = v_order.id;

    insert into public.payment_refund_reviews (order_id, payment_id, provider, amount_cents, currency, reason)
    values (v_order.id, v_payment.id, p_provider, v_payment.amount_cents, v_payment.currency, 'sold_out_after_hold')
    on conflict (payment_id) do nothing;

    return query select v_order.id, v_payment.id, false, 0;
    return;
  end if;

  -- Settlement has one organizer deduction. The processor cost remains on the
  -- order snapshot for Paystack reconciliation and never reduces payment_net.
  if not exists (select 1 from public.ledger_entries le where le.payment_id = v_payment.id) then
    v_gross    := v_order.total_cents;
    v_platform := coalesce(v_order.platform_fee_cents, 0);
    v_net      := coalesce(v_order.organizer_net_cents, v_gross - v_platform);

    insert into public.ledger_entries (org_id, order_id, payment_id, type, amount_cents, currency, meta)
    values (v_order.org_id, v_order.id, v_payment.id, 'order_gross', v_gross, v_order.currency,
            jsonb_build_object('source', 'payment_completion'));

    if v_platform > 0 then
      insert into public.ledger_entries (org_id, order_id, payment_id, type, amount_cents, currency, meta)
      values (v_order.org_id, v_order.id, v_payment.id, 'fee', -v_platform, v_order.currency,
              jsonb_build_object('fee_type', 'platform'));
    end if;

    insert into public.ledger_entries (org_id, order_id, payment_id, type, amount_cents, currency, meta)
    values (v_order.org_id, v_order.id, v_payment.id, 'payment_net', v_net, v_order.currency,
            jsonb_build_object('source', 'payment_completion'));
  end if;

  update public.order_items oi set status = 'issued'
  where oi.order_id = v_order.id and oi.status = 'pending';
  get diagnostics v_issued = row_count;

  update public.orders o set status = 'paid' where o.id = v_order.id;

  if v_order.buyer_id is not null then
    insert into public.notifications (user_id, type, payload, status, channel, dedupe_key)
    values (v_order.buyer_id, 'payment_succeeded',
            jsonb_build_object('orderId', v_order.id, 'paymentId', v_payment.id,
                               'amountCents', v_order.total_cents, 'currency', v_order.currency),
            'pending', 'in_app', 'payment_succeeded:' || v_payment.id::text)
    on conflict do nothing;
  end if;

  insert into public.payment_outbox as ob (order_id, payment_id, topic, payload)
  values (v_order.id, v_payment.id, 'ticket_delivery',
          jsonb_build_object('orderId', v_order.id))
  on conflict (order_id, topic) do nothing;

  return query select v_order.id, v_payment.id, false, v_issued;
end;
$$;

comment on function public.fn_complete_order_payment(uuid, text, text, integer, text, jsonb) is
  'Atomically completes a verified payment. Settlement deducts one platform commission; payment_outbox carries only external ticket delivery. TICK-546: a payment that arrives after the hold lapsed for seats that are gone issues nothing and is listed in payment_refund_reviews.';
