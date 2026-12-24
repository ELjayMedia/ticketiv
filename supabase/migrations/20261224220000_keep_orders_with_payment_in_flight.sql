-- Keep a checkout open while its payment is still in flight.
--
-- fn_expire_stale_checkout_holds runs every 5 minutes and closes pending
-- orders whose hold ran out more than 15 minutes ago. It only spared orders
-- with a pending or succeeded row in public.payments. MTN MoMo and DeltaPay
-- never write a payments row until the payment succeeds: while the buyer is
-- still approving, the only record is a pending row in payment_attempts. So a
-- MoMo prompt approved late found its order already failed, and
-- fn_complete_order_payment refused it (order_not_payable_from_status_failed):
-- the buyer was charged and got no ticket.
--
-- Orders with a pending payment attempt from the last 24 hours are now left
-- alone. Their seats are already released once the hold runs out (capacity
-- only counts pending orders whose hold is still running), so this keeps no
-- inventory back; it only keeps the order payable so a late approval issues
-- the ticket instead of stranding the money. After 24 hours the attempt is
-- treated as abandoned and the order is closed as before.
create or replace function public.fn_expire_stale_checkout_holds(
  p_grace interval default '00:15:00'::interval,
  p_limit integer default 500
)
returns table (expired_orders integer, revoked_items integer, deleted_seat_holds integer)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_orders integer := 0;
  v_items  integer := 0;
  v_holds  integer := 0;
begin
  with candidates as (
    select o.id
    from public.orders o
    where o.status = 'pending'
      and o.hold_expires_at is not null
      and o.hold_expires_at < now() - coalesce(p_grace, interval '15 minutes')
      and not exists (
        select 1 from public.payments p
        where p.order_id = o.id and p.status in ('succeeded', 'pending')
      )
      and not exists (
        select 1 from public.payment_attempts pa
        where pa.order_id = o.id
          and pa.status = 'pending'
          and pa.created_at > now() - interval '24 hours'
      )
    order by o.hold_expires_at
    limit greatest(coalesce(p_limit, 500), 1)
    for update skip locked
  ),
  revoked as (
    update public.order_items oi
    set status = 'revoked'
    where oi.order_id in (select id from candidates)
      and oi.status = 'pending'
    returning 1
  ),
  closed as (
    update public.orders o
    set status = 'failed'
    where o.id in (select id from candidates)
    returning 1
  )
  select (select count(*) from closed), (select count(*) from revoked)
  into v_orders, v_items;

  with pruned as (
    delete from public.seat_holds sh
    where sh.expires_at < now() - interval '1 day'
    returning 1
  )
  select count(*) into v_holds from pruned;

  return query select v_orders, v_items, v_holds;
end;
$$;

revoke all on function public.fn_expire_stale_checkout_holds(interval, integer) from public, anon, authenticated;
grant execute on function public.fn_expire_stale_checkout_holds(interval, integer) to service_role;
