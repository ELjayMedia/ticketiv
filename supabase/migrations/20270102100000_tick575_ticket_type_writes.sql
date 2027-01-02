-- TICK-575: the event editor's ticket-type API wrote a ticket type and its
-- online channel (quota, per-order limit) as separate calls and never checked
-- the channel write, so a failed channel save still reported success. Deleting
-- removed the channel rows first, so if the ticket type itself could not be
-- deleted, it stayed on sale with its channel limits gone.
--
-- fn_save_ticket_type creates or updates a ticket type, its online channel and
-- the audit row in one transaction. fn_delete_ticket_type deletes a ticket
-- type that has no tickets; its channel rows go with it (on delete cascade),
-- and the audit row is written in the same transaction. If any step fails,
-- nothing changes. Service role only: the API routes check the caller first.

create or replace function public.fn_save_ticket_type(
  p_event_id uuid,
  p_ticket_type_id uuid,
  p_fields jsonb,
  p_channel jsonb,
  p_actor_id uuid,
  p_audit jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  -- The columns the ticket builder may set. Anything else is refused.
  c_columns constant text[] := array[
    'name', 'price_cents', 'currency', 'quota', 'per_user_limit', 'sales_status',
    'is_reserved_seating', 'payment_providers', 'sales_paused_at', 'sales_pause_reason'
  ];
  v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
  v_channel jsonb := coalesce(p_channel, '{}'::jsonb);
  v_org_id uuid;
  v_row public.ticket_types%rowtype;
  v_sets text[] := '{}';
  v_col text;
begin
  if jsonb_typeof(v_fields) <> 'object' or jsonb_typeof(v_channel) <> 'object' then
    raise exception 'ticket_type_fields_invalid' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(v_fields) k where not (k = any (c_columns)))
     or exists (select 1 from jsonb_object_keys(v_channel) k where k not in ('quota', 'per_order_limit')) then
    raise exception 'ticket_type_field_not_allowed' using errcode = '22023';
  end if;

  select e.org_id into v_org_id from public.events e where e.id = p_event_id;
  if not found then
    raise exception 'event_not_found' using errcode = 'P0002';
  end if;

  if p_ticket_type_id is null then
    insert into public.ticket_types (
      event_id, name, price_cents, currency, quota, per_user_limit, sales_status,
      is_reserved_seating, payment_providers, sales_paused_at, sales_pause_reason
    )
    select p_event_id, r.name, r.price_cents, r.currency, r.quota, r.per_user_limit,
           coalesce(r.sales_status, 'on_sale'::public.ticket_type_sales_status),
           coalesce(r.is_reserved_seating, false), coalesce(r.payment_providers, '{}'::text[]),
           r.sales_paused_at, r.sales_pause_reason
      from jsonb_populate_record(null::public.ticket_types, v_fields) r
    returning * into v_row;
  else
    select * into v_row
      from public.ticket_types tt
     where tt.id = p_ticket_type_id and tt.event_id = p_event_id
       for update;
    if not found then
      raise exception 'ticket_type_not_found' using errcode = 'P0002';
    end if;

    -- Only the columns that were sent, as the old PostgREST update did, so
    -- triggers on other columns don't fire for a name change.
    foreach v_col in array c_columns loop
      if v_fields ? v_col then
        v_sets := v_sets || format('%I = r.%I', v_col, v_col);
      end if;
    end loop;
    if cardinality(v_sets) > 0 then
      execute format(
        'update public.ticket_types tt set %s from jsonb_populate_record(null::public.ticket_types, $1) r where tt.id = $2 returning tt.*',
        array_to_string(v_sets, ', ')
      ) into v_row using v_fields, v_row.id;
    end if;
  end if;

  if v_channel <> '{}'::jsonb then
    insert into public.ticket_type_channels as c (ticket_type_id, channel, quota, per_order_limit)
    values (v_row.id, 'online'::public.sales_channel, (v_channel ->> 'quota')::integer, (v_channel ->> 'per_order_limit')::integer)
    on conflict (ticket_type_id, channel) do update
      set quota = case when v_channel ? 'quota' then excluded.quota else c.quota end,
          per_order_limit = case when v_channel ? 'per_order_limit' then excluded.per_order_limit else c.per_order_limit end;
  end if;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    v_org_id, p_actor_id, 'ticket_types', v_row.id::text,
    (case when p_ticket_type_id is null then 'insert' else 'update' end)::public.audit_action,
    coalesce(p_audit, '{}'::jsonb)
  );

  return jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'price_cents', v_row.price_cents,
    'currency', v_row.currency,
    'quota', v_row.quota,
    'per_user_limit', v_row.per_user_limit,
    'sales_status', v_row.sales_status,
    'is_reserved_seating', v_row.is_reserved_seating,
    'payment_providers', to_jsonb(v_row.payment_providers),
    'created_at', v_row.created_at
  );
end;
$function$;

comment on function public.fn_save_ticket_type(uuid, uuid, jsonb, jsonb, uuid, jsonb) is
  'TICK-575: create (p_ticket_type_id null) or update a ticket type, its online channel and the audit row in one transaction. Service role only.';

revoke all on function public.fn_save_ticket_type(uuid, uuid, jsonb, jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.fn_save_ticket_type(uuid, uuid, jsonb, jsonb, uuid, jsonb) to service_role;

create or replace function public.fn_delete_ticket_type(
  p_event_id uuid,
  p_ticket_type_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_org_id uuid;
  v_row public.ticket_types%rowtype;
begin
  select e.org_id into v_org_id from public.events e where e.id = p_event_id;
  if not found then
    raise exception 'event_not_found' using errcode = 'P0002';
  end if;

  -- The row lock also holds back a checkout adding a ticket of this type
  -- until the delete has finished.
  select * into v_row
    from public.ticket_types tt
   where tt.id = p_ticket_type_id and tt.event_id = p_event_id
     for update;
  if not found then
    raise exception 'ticket_type_not_found' using errcode = 'P0002';
  end if;

  if exists (select 1 from public.order_items oi where oi.ticket_type_id = v_row.id) then
    raise exception 'ticket_type_has_tickets' using errcode = '23503';
  end if;

  -- ticket_type_channels rows go with it (on delete cascade).
  delete from public.ticket_types where id = v_row.id;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (v_org_id, p_actor_id, 'ticket_types', v_row.id::text, 'delete'::public.audit_action,
          jsonb_build_object('event_id', p_event_id, 'name', v_row.name));

  return jsonb_build_object('id', v_row.id, 'name', v_row.name);
end;
$function$;

comment on function public.fn_delete_ticket_type(uuid, uuid, uuid) is
  'TICK-575: delete a ticket type with no tickets, with its channels and the audit row, in one transaction. Service role only.';

revoke all on function public.fn_delete_ticket_type(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_delete_ticket_type(uuid, uuid, uuid) to service_role;
