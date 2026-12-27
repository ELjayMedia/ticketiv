-- TICK-465: let a waitlist checkout reach Paystack and finish.
--
-- fn_create_waitlist_checkout_order sets the offer to 'checkout_pending', and
-- fn_complete_waitlist_after_payment(_webhook) sets it to 'fulfilled'. The
-- table's check constraint only allowed active, offered, converted, expired
-- and cancelled, so both statements were refused and no waitlist checkout
-- could ever be paid for. The UAT preflight on 27 Dec 2026 confirmed both
-- refusals (in a rolled-back transaction).
--
-- The two statuses the functions already write are added. Every existing
-- value stays allowed, so no row needs changing.
--
-- The same migration also fixes fn_complete_waitlist_after_payment_webhook
-- (below), which could not run at all.
--
-- Rollback: put the old constraint back once no row holds either new status,
-- and restore the baseline body of the completion function.

alter table public.waitlists drop constraint if exists waitlists_status_check;
alter table public.waitlists
  add constraint waitlists_status_check
  check (status = any (array[
    'active'::text,
    'offered'::text,
    'checkout_pending'::text,
    'converted'::text,
    'fulfilled'::text,
    'expired'::text,
    'cancelled'::text
  ]));

comment on constraint waitlists_status_check on public.waitlists is
  'TICK-465: includes checkout_pending (set by fn_create_waitlist_checkout_order) and fulfilled (set by the waitlist completion functions).';

-- ---------------------------------------------------------------------------
-- fn_complete_waitlist_after_payment_webhook could never finish either.
--
-- It returns a column called order_id, so inside the function the bare
-- "where order_id = v_order.id" in its two order_items counts is ambiguous
-- (the output column or the table's column) and Postgres refuses it. The
-- isolated gate run of this PR's harness hit exactly that. The body below is
-- the baseline's, unchanged except that those two counts name the table.
-- Grants are kept by create or replace (service_role only).
-- ---------------------------------------------------------------------------
create or replace function public.fn_complete_waitlist_after_payment_webhook(p_payment_id uuid)
returns table(waitlist_id uuid, order_id uuid, issued_count integer, already_completed boolean)
language plpgsql
security definer
set search_path to 'public'
as $$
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
$$;
