-- TICK-509: inventory-protected no-money claim. No external provider call or
-- synthetic payment is needed for a genuine zero-price order.
create or replace function public.fn_claim_complimentary_order(
  p_event_id uuid, p_buyer_id uuid, p_buyer_email text, p_items jsonb
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_order public.orders%rowtype;
begin
  if p_buyer_email is null or char_length(trim(p_buyer_email)) > 254
      or trim(p_buyer_email) !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
    raise exception 'valid_buyer_email_required' using errcode = 'P0001';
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

  -- Queue only transactional delivery via the existing outbox. NULL payment ID
  -- is an explicit no-money case. Do not add the purchaser to marketing lists.
  insert into public.payment_outbox (order_id, payment_id, topic, payload)
  values (v_order_id, null, 'ticket_delivery', jsonb_build_object('orderId', v_order_id));
  return v_order_id;
end;
$$;

revoke all on function public.fn_claim_complimentary_order(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.fn_claim_complimentary_order(uuid, uuid, text, jsonb) to service_role;
