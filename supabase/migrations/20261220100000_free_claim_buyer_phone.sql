-- Free (complimentary) claims: a cellphone number is enough, like paid
-- checkout (20261220090000_checkout_buyer_phone). fn_claim_complimentary_order
-- gains p_buyer_phone (last, defaulted) and needs an email OR a phone. The
-- retry check now compares both contacts. Body otherwise as TICK-509.
--
-- Runs after 20261220090000 (the 6-argument fn_create_inventory_protected_order).

drop function if exists public.fn_claim_complimentary_order(uuid, uuid, text, jsonb, uuid);

create function public.fn_claim_complimentary_order(
  p_event_id uuid, p_buyer_id uuid, p_buyer_email text, p_items jsonb, p_claim_id uuid,
  p_buyer_phone text default null
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_order public.orders%rowtype;
  v_same_items boolean;
  v_email text := nullif(trim(coalesce(p_buyer_email, '')), '');
  v_phone text := nullif(trim(coalesce(p_buyer_phone, '')), '');
begin
  if v_email is null and v_phone is null then
    raise exception 'buyer_contact_required' using errcode = 'P0001';
  end if;
  if v_email is not null and (char_length(v_email) > 254
      or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$') then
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
    if v_order.buyer_id = p_buyer_id and v_order.buyer_email is not distinct from v_email
        and v_order.buyer_phone is not distinct from v_phone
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
  from public.fn_create_inventory_protected_order(p_event_id, p_buyer_id, v_email, p_items, null, v_phone) created;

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

revoke all on function public.fn_claim_complimentary_order(uuid, uuid, text, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_claim_complimentary_order(uuid, uuid, text, jsonb, uuid, text) to service_role;
