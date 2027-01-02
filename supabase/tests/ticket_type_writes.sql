-- TICK-575: a ticket type, its online channel and the audit row are saved or
-- deleted together. Isolated database only; everything rolls back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  suffix text := substr(md5(random()::text), 1, 8);
  v_org uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_actor uuid := gen_random_uuid();
  v_order uuid := gen_random_uuid();
  v_result jsonb;
  v_id uuid;
  v_sold uuid;
  v_before jsonb;
  v_after jsonb;
begin
  -- As the API routes call it.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_actor, 'actor-' || suffix || '@uat.ticketiv.invalid', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.organizations (id, name, slug) values (v_org, 'Ticket type test', 'tt-' || suffix);
  insert into public.events (id, org_id, title, slug, status, licensed_capacity)
  values (v_event, v_org, 'Ticket type test', 'test-tt-' || suffix, 'draft', 100);

  -- 1. Create: ticket type, online channel and audit row together.
  v_result := public.fn_save_ticket_type(v_event, null,
    jsonb_build_object('name', 'General', 'price_cents', 15000, 'currency', 'SZL', 'quota', 50,
                       'per_user_limit', null, 'sales_status', 'on_sale', 'is_reserved_seating', false,
                       'payment_providers', jsonb_build_array('momo'), 'sales_paused_at', null, 'sales_pause_reason', null),
    jsonb_build_object('quota', 40, 'per_order_limit', 4), v_actor, jsonb_build_object('event_id', v_event));
  v_id := (v_result ->> 'id')::uuid;
  if (v_result ->> 'quota')::int <> 50 or v_result -> 'payment_providers' <> '["momo"]'::jsonb then
    raise exception 'create returned the wrong ticket type: %', v_result;
  end if;
  if not exists (select 1 from public.ticket_type_channels where ticket_type_id = v_id and channel = 'online' and quota = 40 and per_order_limit = 4) then
    raise exception 'create did not save the online channel';
  end if;
  if not exists (select 1 from public.audit_log where record_id = v_id::text and action = 'insert') then
    raise exception 'create wrote no audit row';
  end if;

  -- 2. A channel that can't be saved undoes the whole create.
  begin
    perform public.fn_save_ticket_type(v_event, null,
      jsonb_build_object('name', 'Broken', 'price_cents', 0, 'currency', 'SZL', 'quota', 5, 'sales_status', 'on_sale'),
      jsonb_build_object('quota', -1), v_actor);
    raise exception 'a bad channel quota was accepted';
  exception when check_violation then null;
  end;
  if exists (select 1 from public.ticket_types where event_id = v_event and name = 'Broken') then
    raise exception 'a failed channel save left the ticket type behind';
  end if;

  -- 3. Update: only the fields sent change; a failed channel save changes nothing.
  select to_jsonb(tt) - 'updated_at' into v_before from public.ticket_types tt where id = v_id;
  begin
    perform public.fn_save_ticket_type(v_event, v_id, jsonb_build_object('name', 'Renamed', 'quota', 60),
      jsonb_build_object('per_order_limit', -2), v_actor);
    raise exception 'a bad per-order limit was accepted';
  exception when check_violation then null;
  end;
  select to_jsonb(tt) - 'updated_at' into v_after from public.ticket_types tt where id = v_id;
  if v_after is distinct from v_before then
    raise exception 'a failed channel save still changed the ticket type';
  end if;

  v_result := public.fn_save_ticket_type(v_event, v_id, jsonb_build_object('name', 'Renamed'), '{}'::jsonb, v_actor);
  if v_result ->> 'name' <> 'Renamed' or (v_result ->> 'quota')::int <> 50 then
    raise exception 'update changed more than it was sent: %', v_result;
  end if;
  v_result := public.fn_save_ticket_type(v_event, v_id, '{}'::jsonb, jsonb_build_object('quota', 30), v_actor);
  if not exists (select 1 from public.ticket_type_channels where ticket_type_id = v_id and quota = 30 and per_order_limit = 4) then
    raise exception 'a channel-only update lost the per-order limit or the quota';
  end if;

  -- 4. Over the licensed capacity is refused with the capacity error.
  begin
    perform public.fn_save_ticket_type(v_event, v_id, jsonb_build_object('quota', 500), '{}'::jsonb, v_actor);
    raise exception 'a quota over the licensed capacity was accepted';
  exception when raise_exception then
    if sqlerrm <> 'licensed_capacity_exceeded' then raise; end if;
  end;

  -- 5. Unknown columns and another event's ticket type are refused.
  begin
    perform public.fn_save_ticket_type(v_event, v_id, jsonb_build_object('event_id', gen_random_uuid()), '{}'::jsonb, v_actor);
    raise exception 'an unknown column was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.fn_save_ticket_type(gen_random_uuid(), v_id, jsonb_build_object('name', 'x'), '{}'::jsonb, v_actor);
    raise exception 'a ticket type was changed through another event';
  exception when no_data_found then null;
  end;

  -- 6. A ticket type with tickets is not deleted, and keeps its channel.
  v_sold := (public.fn_save_ticket_type(v_event, null,
    jsonb_build_object('name', 'Sold', 'price_cents', 0, 'currency', 'SZL', 'quota', 5, 'sales_status', 'on_sale'),
    jsonb_build_object('quota', 5), v_actor) ->> 'id')::uuid;
  insert into public.orders (id, org_id, channel, total_cents, subtotal_cents, status, currency, order_currency)
  values (v_order, v_org, 'comp', 0, 0, 'pending', 'SZL', 'SZL');
  insert into public.order_items (order_id, ticket_type_id, ticket_code, status)
  values (v_order, v_sold, 'TT-' || suffix, 'issued');
  begin
    perform public.fn_delete_ticket_type(v_event, v_sold, v_actor);
    raise exception 'a ticket type with tickets was deleted';
  exception when foreign_key_violation then
    if sqlerrm <> 'ticket_type_has_tickets' then raise; end if;
  end;
  if not exists (select 1 from public.ticket_type_channels where ticket_type_id = v_sold) then
    raise exception 'a refused delete still removed the channel';
  end if;

  -- 7. A ticket type with no tickets goes, with its channel and an audit row.
  perform public.fn_delete_ticket_type(v_event, v_id, v_actor);
  if exists (select 1 from public.ticket_types where id = v_id)
     or exists (select 1 from public.ticket_type_channels where ticket_type_id = v_id)
     or not exists (select 1 from public.audit_log where record_id = v_id::text and action = 'delete') then
    raise exception 'delete did not remove the ticket type and channel with an audit row';
  end if;

  -- 8. Only the server may call them.
  if has_function_privilege('authenticated', 'public.fn_save_ticket_type(uuid, uuid, jsonb, jsonb, uuid, jsonb)', 'execute')
     or has_function_privilege('anon', 'public.fn_save_ticket_type(uuid, uuid, jsonb, jsonb, uuid, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.fn_delete_ticket_type(uuid, uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public.fn_delete_ticket_type(uuid, uuid, uuid)', 'execute') then
    raise exception 'browser roles can call the ticket type functions';
  end if;
end;
$$;
rollback;
