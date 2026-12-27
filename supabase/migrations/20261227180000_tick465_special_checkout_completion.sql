-- TICK-465: let paid resale and waitlist checkouts finish.
--
-- Three database faults stopped both flows. The first refused every waitlist
-- checkout; the other two appeared only after the buyer had paid.
--   1. waitlists_status_check did not allow 'checkout_pending' or 'fulfilled',
--      which the waitlist checkout and completion functions write.
--   2. fn_complete_waitlist_after_payment_webhook filtered order_items on a
--      bare order_id, which is also one of its output columns, so PostgreSQL
--      rejected the statement as ambiguous.
--   3. resale_listing_guard also ran when a listing was closed. Completing a
--      resale records a finished transfer first, so marking the listing sold
--      was refused as "has an active transfer".

alter table public.waitlists drop constraint waitlists_status_check;
alter table public.waitlists add constraint waitlists_status_check
  check (status in ('active', 'offered', 'checkout_pending', 'fulfilled', 'converted', 'expired', 'cancelled'));

CREATE OR REPLACE FUNCTION public.fn_complete_waitlist_after_payment_webhook(p_payment_id uuid)
 RETURNS TABLE(waitlist_id uuid, order_id uuid, issued_count integer, already_completed boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_payment public.payments%rowtype;
  v_waitlist public.waitlists%rowtype;
  v_waitlist_id uuid;
  v_ticket_type public.ticket_types%rowtype;
  v_order public.orders%rowtype;
  v_quantity integer;
  v_i integer;
  v_issued_count integer := 0;
begin
  select * into v_payment from public.payments where id = p_payment_id for update;
  if not found then raise exception 'payment not found' using errcode = 'P0002'; end if;
  if v_payment.status <> 'succeeded' then raise exception 'payment has not succeeded' using errcode = 'P0001'; end if;
  if v_payment.payload ->> 'kind' is distinct from 'waitlist_checkout' then raise exception 'payment is not a waitlist checkout' using errcode = 'P0001'; end if;

  v_waitlist_id := (v_payment.payload ->> 'waitlist_id')::uuid;

  select * into v_waitlist from public.waitlists where id = v_waitlist_id for update;
  if not found then raise exception 'waitlist offer not found' using errcode = 'P0002'; end if;

  select * into v_order from public.orders where id = v_payment.order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;

  if lower(v_waitlist.status) = 'fulfilled' then
    select count(*)::integer into v_issued_count from public.order_items oi where oi.order_id = v_order.id;
    return query select v_waitlist.id, v_order.id, v_issued_count, true;
    return;
  end if;

  if v_waitlist.ticket_type_id is null then raise exception 'waitlist offer has no ticket type' using errcode = 'P0001'; end if;

  select * into v_ticket_type from public.ticket_types where id = v_waitlist.ticket_type_id;
  if not found then raise exception 'ticket type not found' using errcode = 'P0002'; end if;

  v_quantity := greatest(1, coalesce(v_waitlist.quantity_requested, 1));

  select count(*)::integer into v_issued_count
  from public.order_items oi where oi.order_id = v_order.id and oi.ticket_type_id = v_ticket_type.id;

  if v_issued_count = 0 then
    for v_i in 1..v_quantity loop
      insert into public.order_items (order_id, ticket_type_id, ticket_code, status, name, holder_name, holder_email)
      values (
        v_order.id, v_ticket_type.id, upper(replace(gen_random_uuid()::text, '-', '')), 'issued',
        v_ticket_type.name,
        trim(coalesce(v_waitlist.first_name, '') || ' ' || coalesce(v_waitlist.last_name, '')),
        coalesce(v_waitlist.email, v_order.buyer_email)
      );
      v_issued_count := v_issued_count + 1;
    end loop;
  end if;

  update public.orders set status = 'paid' where id = v_order.id;
  update public.payment_attempts set status = 'succeeded' where payment_id = v_payment.id;
  update public.waitlists set status = 'fulfilled' where id = v_waitlist.id;

  insert into public.notifications (user_id, type, payload, status, channel, dedupe_key)
  values (
    v_order.buyer_id, 'waitlist_offer_fulfilled',
    jsonb_build_object('waitlistId', v_waitlist.id, 'orderId', v_order.id, 'eventId', v_waitlist.event_id),
    'pending', 'in_app',
    'waitlist_offer_fulfilled:' || v_waitlist.id::text || ':' || v_order.buyer_id::text
  )
  on conflict do nothing;

  return query select v_waitlist.id, v_order.id, v_issued_count, false;
end;
$function$;

create or replace function public.resale_listing_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $function$
begin
  -- Only an open listing has to be resellable. Closing one (sold, cancelled,
  -- expired) must always be possible, also after the ticket moved.
  if new.status <> 'active' then
    return new;
  end if;

  if not public.fn_ticket_is_transferable(new.order_item_id) then
    raise exception 'Order item % is not transferable or resellable', new.order_item_id;
  end if;

  if exists (
    select 1 from public.transfers t
    where t.order_item_id = new.order_item_id
      and t.status in ('requested', 'pending', 'accepted', 'completed')
  ) then
    raise exception 'Order item % has an active transfer', new.order_item_id;
  end if;

  return new;
end;
$function$;

-- With both checkouts able to complete, these two direct writes would become
-- ways to buy what is not on offer.
--   * A waitlisted buyer could set their own row to 'offered' and buy a
--     sold-out ticket. They may still cancel; only event staff make offers.
--   * A seller could insert or edit a listing directly, past the price cap and
--     ownership checks in fn_publish_resale_listing. The app never does this.
alter policy waitlists_update on public.waitlists
  using (
    user_id = app.uid()
    or exists (
      select 1 from public.events e
      where e.id = waitlists.event_id
        and app.is_event_staff_of(e.id, array['organizer_admin'::public.app_role])
    )
  )
  with check (
    (user_id = app.uid() and status = 'cancelled')
    or exists (
      select 1 from public.events e
      where e.id = waitlists.event_id
        and app.is_event_staff_of(e.id, array['organizer_admin'::public.app_role])
    )
  );

revoke insert, update, delete on public.resale_listings from anon, authenticated;
