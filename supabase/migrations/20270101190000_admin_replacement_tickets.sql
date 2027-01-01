-- Any refund, partial ones included, voids the ticket it is for
-- (handle_refund_processed; confirmed by the owner 2027-01-01). The owner can
-- then give the person a new ticket, free of charge, from the admin console.
--
-- admin_issue_replacement_ticket makes a zero-total 'comp' order holding one
-- ticket of the same type. The refunded order, its payment and the ledger are
-- not touched, and the old code stays void. It counts against the ticket
-- quota like any other ticket. Service role only: the console checks the
-- caller, and the function checks again that the actor is an active owner.

-- The code generator asked Postgres for a 'base32' encoding, which does not
-- exist, so it always failed, and with it the console's "Reissue a ticket".
-- Same format as intended: 12 characters of A-Z and 2-7 (60 random bits).
create or replace function app.gen_ticket_code()
returns text
language plpgsql
set search_path to 'pg_catalog', 'app', 'public', 'extensions'
as $function$
declare
  v_bytes bytea;
  v_code text;
begin
  loop
    v_bytes := gen_random_bytes(12);
    select string_agg(substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', (get_byte(v_bytes, n) & 31) + 1, 1), '' order by n)
      into v_code
      from generate_series(0, 11) n;
    v_code := substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4) || '-' || substr(v_code, 9, 4);
    exit when not exists (select 1 from public.order_items oi where oi.ticket_code = v_code);
  end loop;
  return v_code;
end;
$function$;

create table public.ticket_replacements (
  voided_order_item_id uuid primary key references public.order_items(id) on delete cascade,
  new_order_item_id uuid not null unique references public.order_items(id) on delete cascade,
  issued_by uuid references auth.users(id) on delete set null,
  reason text not null,
  created_at timestamptz not null default now()
);

comment on table public.ticket_replacements is
  'One replacement ticket per refunded ticket, issued by the owner in the admin console. Server-side only.';

alter table public.ticket_replacements enable row level security;
revoke all on public.ticket_replacements from public, anon, authenticated;
grant select, insert on public.ticket_replacements to service_role;

create or replace function public.admin_issue_replacement_ticket(
  p_order_item_id uuid,
  p_actor_id uuid,
  p_reason text,
  p_recipient_email text default null
)
returns table (new_order_id uuid, new_order_item_id uuid, new_ticket_code text)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_item public.order_items%rowtype;
  v_order public.orders%rowtype;
  v_event public.events%rowtype;
  v_currency text;
  v_email text := lower(nullif(trim(coalesce(p_recipient_email, '')), ''));
  v_same boolean;
  v_buyer uuid;
  v_order_id uuid;
  v_item_id uuid;
  v_code text := app.gen_ticket_code();
begin
  if p_actor_id is null or not exists (
    select 1 from public.admin_users au
     where au.user_id = p_actor_id and au.active is true and au.role_tier::text = 'super_admin'
  ) then
    raise exception 'owner_required' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 10 then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  -- The row lock makes two clicks queue up; the second sees the replacement.
  select * into v_item from public.order_items where id = p_order_item_id for update;
  if not found then
    raise exception 'ticket_not_found' using errcode = 'P0002';
  end if;
  if v_item.status <> 'refunded'::public.order_item_status then
    raise exception 'ticket_not_refunded' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.ticket_replacements r where r.voided_order_item_id = v_item.id) then
    raise exception 'ticket_already_replaced' using errcode = 'P0001';
  end if;

  select * into v_order from public.orders where id = v_item.order_id;
  select tt.currency into v_currency from public.ticket_types tt where tt.id = v_item.ticket_type_id;
  select e.* into v_event
    from public.events e join public.ticket_types tt on tt.event_id = e.id
   where tt.id = v_item.ticket_type_id;
  if v_event.cancelled_at is not null
     or coalesce(v_event.ends_at, v_event.starts_at + interval '24 hours') <= now() then
    raise exception 'event_closed' using errcode = 'P0001';
  end if;

  -- Same person unless another address was typed.
  v_same := v_email is null or v_email = lower(coalesce(v_order.buyer_email, v_order.email, ''));
  if v_same then
    v_buyer := v_order.buyer_id;
  else
    select u.id into v_buyer from auth.users u
     where lower(u.email) = v_email and u.email_confirmed_at is not null
     limit 1;
  end if;

  insert into public.orders (
    org_id, buyer_id, total_cents, subtotal_cents, currency, status, channel, item_count,
    buyer_email, email, buyer_phone, phone
  ) values (
    v_order.org_id, v_buyer, 0, 0, v_currency, 'pending'::public.order_status, 'comp'::public.sales_channel, 1,
    case when v_same then v_order.buyer_email else v_email end,
    case when v_same then v_order.email else v_email end,
    case when v_same then v_order.buyer_phone end,
    case when v_same then v_order.phone end
  ) returning id into v_order_id;

  begin
    insert into public.order_items (
      order_id, ticket_type_id, seat_id, status, ticket_code, holder_name, holder_email, holder_phone
    ) values (
      v_order_id, v_item.ticket_type_id, v_item.seat_id, 'pending'::public.order_item_status, v_code,
      case when v_same then v_item.holder_name end,
      case when v_same then v_item.holder_email else v_email end,
      case when v_same then v_item.holder_phone end
    ) returning id into v_item_id;
  exception when unique_violation then
    if v_item.seat_id is null then raise; end if;
    raise exception 'seat_taken' using errcode = 'P0001';
  end;

  -- Same counting rule as checkout. It locks the ticket type first.
  if not app.order_fits_quota(v_order_id) then
    raise exception 'sold_out' using errcode = 'P0001';
  end if;

  update public.order_items set status = 'issued'::public.order_item_status where id = v_item_id;
  update public.orders set status = 'paid'::public.order_status where id = v_order_id;

  insert into public.ticket_replacements (voided_order_item_id, new_order_item_id, issued_by, reason)
  values (v_item.id, v_item_id, p_actor_id, trim(p_reason));

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    v_order.org_id, p_actor_id, 'order_items', v_item_id::text, 'other'::public.audit_action,
    jsonb_build_object(
      'business_action', 'admin_console',
      'action', 'issue_replacement_ticket',
      'summary', 'New ticket issued for a refunded one',
      'reason', trim(p_reason),
      'order_id', v_order.id,
      'voided_order_item_id', v_item.id,
      'new_order_id', v_order_id,
      'new_order_item_id', v_item_id,
      'sent_to_other_address', not v_same
    )
  );

  return query select v_order_id, v_item_id, v_code;
end;
$function$;

revoke all on function public.admin_issue_replacement_ticket(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_issue_replacement_ticket(uuid, uuid, text, text) to service_role;
