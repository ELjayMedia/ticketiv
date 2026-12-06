-- TICK-509: inventory-protected no-money claim. No external provider call or
-- synthetic payment is needed for a genuine zero-price order.
create table if not exists public.complimentary_order_claims (
  claim_id uuid primary key,
  order_id uuid not null unique references public.orders(id) on delete cascade
);
alter table public.complimentary_order_claims enable row level security;
revoke all on table public.complimentary_order_claims from public, anon, authenticated;
grant select, insert on public.complimentary_order_claims to service_role;

create or replace function public.fn_claim_complimentary_order(
  p_event_id uuid, p_buyer_id uuid, p_buyer_email text, p_items jsonb, p_claim_id uuid
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_order public.orders%rowtype;
  v_same_items boolean;
begin
  if p_buyer_email is null or char_length(trim(p_buyer_email)) > 254
      or trim(p_buyer_email) !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception 'valid_buyer_email_required' using errcode = 'P0001';
  end if;

  if p_claim_id is null then
    raise exception 'free_checkout_claim_id_required' using errcode = 'P0001';
  end if;

  -- Prevent double issues from submissions with the same request ID, including
  -- overlapping retries. Never return another buyer's order.
  perform pg_advisory_xact_lock(hashtextextended('ticketiv:free-claim:' || p_claim_id::text, 0));
  select o.* into v_order from public.orders o
  join public.complimentary_order_claims c on c.order_id = o.id where c.claim_id = p_claim_id;
  if found then
    select
      (select jsonb_object_agg(oi.ticket_type_id, oi.quantity) from (
        select item.ticket_type_id, count(*) as quantity
        from public.order_items item join public.ticket_types tt on tt.id = item.ticket_type_id
        where item.order_id = v_order.id and tt.event_id = p_event_id group by item.ticket_type_id
      ) oi) = (select jsonb_object_agg(item->>'ticketTypeId', (item->>'quantity')::integer) from jsonb_array_elements(p_items) item)
    into v_same_items;
    if v_order.buyer_id = p_buyer_id and v_order.buyer_email = trim(p_buyer_email)
        and v_order.status = 'paid' and v_same_items is true then
      return v_order.id;
    end if;
    raise exception 'free_checkout_claim_conflict' using errcode = 'P0001';
  end if;

  -- Serialize against changes to publication/cancellation while claiming.
  perform 1 from public.events e where e.id = p_event_id and e.status = 'published'
    and e.visibility = 'public' and e.cancelled_at is null for share;
  if not found then
    raise exception 'event_not_available' using errcode = 'P0001';
  end if;

  -- This call locks ticket types and checks quantities, inventory, per-buyer
  -- limits and the online channel. An exception below rolls back its inserts.
  select (created.order_row->>'id')::uuid into strict v_order_id
  from public.fn_create_inventory_protected_order(p_event_id, p_buyer_id, trim(p_buyer_email), p_items) created;

  select * into strict v_order from public.orders o where o.id = v_order_id for update;

  -- Fail closed on mixed/nonzero tickets and fees. The existing paid state is
  -- also Ticketiv's fulfilled state; no payment row/attempt/ledger is inserted.
  if v_order.total_cents is distinct from 0 or v_order.subtotal_cents is distinct from 0
      or exists (
        select 1 from public.order_items oi join public.ticket_types tt on tt.id = oi.ticket_type_id
        where oi.order_id = v_order_id and tt.price_cents is distinct from 0
      ) then
    raise exception 'free_checkout_price_changed' using errcode = 'P0001';
  end if;
  if v_order.status <> 'pending' then
    raise exception 'free_checkout_order_state_invalid' using errcode = 'P0001';
  end if;

  -- Existing transition issues pending tickets through the database trigger.
  update public.orders set status = 'paid' where id = v_order_id;
  if not exists (select 1 from public.order_items where order_id = v_order_id and status = 'issued')
    or exists (select 1 from public.order_items where order_id = v_order_id and status <> 'issued')
    or exists (select 1 from public.orders where id = v_order_id and total_cents is distinct from 0) then
    raise exception 'free_checkout_issue_incomplete' using errcode = 'P0001';
  end if;

  insert into public.complimentary_order_claims (claim_id, order_id) values (p_claim_id, v_order_id);

  -- Queue only transactional delivery via the existing outbox. NULL payment ID
  -- is an explicit no-money case. Do not add the purchaser to marketing lists.
  insert into public.payment_outbox (order_id, payment_id, topic, payload)
  values (v_order_id, null, 'ticket_delivery', jsonb_build_object('orderId', v_order_id, 'pilot', 'complimentary-uat', 'eventId', p_event_id));
  return v_order_id;
end;
$$;

revoke all on function public.fn_claim_complimentary_order(uuid, uuid, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.fn_claim_complimentary_order(uuid, uuid, text, jsonb, uuid) to service_role;

-- Claim only the just-committed pilot order, never unrelated orders on a
-- buyer request. The lease keeps existing broad workers off the entry.
create or replace function public.fn_claim_complimentary_delivery(p_order_id uuid)
returns setof public.payment_outbox
language sql
set search_path = ''
as $$
  with claim as (
    select ob.id from public.payment_outbox ob
    join public.complimentary_order_claims c on c.order_id = ob.order_id
    where ob.order_id = p_order_id
      and ob.payment_id is null and ob.topic = 'ticket_delivery'
      and ob.status in ('pending', 'processing') and ob.available_at <= now() and ob.attempts < 8
    for update of ob skip locked
  )
  update public.payment_outbox ob
  set status = 'processing', attempts = ob.attempts + 1, locked_at = now(), available_at = now() + interval '10 minutes'
  from claim where ob.id = claim.id
  returning ob.*;
$$;

revoke all on function public.fn_claim_complimentary_delivery(uuid) from public, anon, authenticated;
grant execute on function public.fn_claim_complimentary_delivery(uuid) to service_role;
