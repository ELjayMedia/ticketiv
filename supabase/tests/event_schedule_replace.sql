-- TICK-574: saving an event's schedule is one transaction. Isolated database
-- only; everything rolls back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  suffix text := substr(md5(random()::text), 1, 8);
  v_org uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_actor uuid := gen_random_uuid();
  v_day_one uuid := gen_random_uuid();
  v_day_two uuid := gen_random_uuid();
  v_day_type uuid := gen_random_uuid();
  v_result jsonb;
  v_before jsonb;
  v_after jsonb;
  v_count integer;
  v_msg text;
begin
  -- As the API routes call it.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users (id, email, aud, role, instance_id)
  values (v_actor, 'actor-' || suffix || '@uat.ticketiv.invalid', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000');
  insert into public.organizations (id, name, slug) values (v_org, 'Schedule test', 'schedule-' || suffix);
  insert into public.events (id, org_id, title, slug, status, starts_at, ends_at)
  values (v_event, v_org, 'Two-day festival', 'test-schedule-' || suffix, 'draft',
          '2027-03-05 16:00+00', '2027-03-06 22:00+00');
  insert into public.event_dates (id, event_id, starts_at, ends_at) values
    (v_day_one, v_event, '2027-03-05 16:00+00', '2027-03-05 22:00+00'),
    (v_day_two, v_event, '2027-03-06 16:00+00', '2027-03-06 22:00+00');
  insert into public.ticket_types (id, event_id, name, price_cents, quota, currency, admission_date_id)
  values (v_day_type, v_event, 'Saturday only', 0, 10, 'SZL', v_day_two);

  -- 1. Saving it unchanged keeps both sessions, their ids and the day ticket's link.
  v_result := public.fn_replace_event_schedule(v_event, v_actor, jsonb_build_array(
    jsonb_build_object('starts_at', '2027-03-06T16:00:00Z', 'ends_at', '2027-03-06T22:00:00Z'),
    jsonb_build_object('starts_at', '2027-03-05T16:00:00Z', 'ends_at', '2027-03-05T22:00:00Z')), 'Africa/Mbabane');
  select count(*) into v_count from public.event_dates where event_id = v_event;
  if v_count <> 2 or not exists (select 1 from public.event_dates where id = v_day_one)
     or not exists (select 1 from public.event_dates where id = v_day_two) then
    raise exception 'unchanged save replaced the sessions';
  end if;
  if jsonb_array_length(v_result -> 'dates') <> 2 or (v_result -> 'dates' -> 0 ->> 'id')::uuid <> v_day_one then
    raise exception 'unchanged save returned the wrong sessions: %', v_result;
  end if;

  -- 2. Moving or removing the session a day ticket uses is refused, and nothing changes.
  select jsonb_agg(to_jsonb(ed) - 'updated_at' order by ed.id) into v_before from public.event_dates ed where ed.event_id = v_event;
  for v_msg in select unnest(array['move', 'remove']) loop
    begin
      if v_msg = 'move' then
        perform public.fn_replace_event_schedule(v_event, v_actor, jsonb_build_array(
          jsonb_build_object('starts_at', '2027-03-05T16:00:00Z', 'ends_at', '2027-03-05T22:00:00Z'),
          jsonb_build_object('starts_at', '2027-03-06T17:00:00Z', 'ends_at', '2027-03-06T23:00:00Z')));
      else
        perform public.fn_replace_event_schedule(v_event, v_actor, jsonb_build_array(
          jsonb_build_object('starts_at', '2027-03-05T16:00:00Z', 'ends_at', '2027-03-05T22:00:00Z')));
      end if;
      raise exception 'a session in use was allowed to %', v_msg;
    exception when foreign_key_violation then
      if sqlerrm <> 'admission_date_in_use' then raise; end if;
    end;
  end loop;
  select jsonb_agg(to_jsonb(ed) - 'updated_at' order by ed.id) into v_after from public.event_dates ed where ed.event_id = v_event;
  if v_after is distinct from v_before then
    raise exception 'a refused save still changed the sessions';
  end if;

  -- 3. Bad input changes nothing.
  begin
    perform public.fn_replace_event_schedule(v_event, v_actor, '[]'::jsonb);
    raise exception 'an empty schedule was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.fn_replace_event_schedule(v_event, v_actor, jsonb_build_array(
      jsonb_build_object('starts_at', '2027-03-05T22:00:00Z', 'ends_at', '2027-03-05T16:00:00Z')));
    raise exception 'a session ending before it starts was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.fn_replace_event_schedule(v_event, v_actor, jsonb_build_array(
      jsonb_build_object('starts_at', 'not a time', 'ends_at', '2027-03-05T16:00:00Z')));
    raise exception 'an unreadable time was accepted';
  exception when invalid_datetime_format then null;
  end;
  select jsonb_agg(to_jsonb(ed) - 'updated_at' order by ed.id) into v_after from public.event_dates ed where ed.event_id = v_event;
  if v_after is distinct from v_before then
    raise exception 'bad input still changed the sessions';
  end if;

  -- 4. Changing a free session replaces only that one. The event ends at the
  --    latest end, not the last row's end, and the audit row is written.
  v_result := public.fn_replace_event_schedule(v_event, v_actor, jsonb_build_array(
    jsonb_build_object('starts_at', '2027-03-04T10:00:00Z', 'ends_at', '2027-03-07T02:00:00Z'),
    jsonb_build_object('starts_at', '2027-03-06T16:00:00Z', 'ends_at', '2027-03-06T22:00:00Z')), null, 'dates');
  if exists (select 1 from public.event_dates where id = v_day_one)
     or not exists (select 1 from public.event_dates where id = v_day_two)
     or (select count(*) from public.event_dates where event_id = v_event) <> 2 then
    raise exception 'changing the free session touched the wrong rows';
  end if;
  if (select starts_at from public.events where id = v_event) <> '2027-03-04 10:00+00'
     or (select ends_at from public.events where id = v_event) <> '2027-03-07 02:00+00' then
    raise exception 'event start/end is not the earliest start and latest end';
  end if;
  if (select tz from public.events where id = v_event) <> 'Africa/Mbabane' then
    raise exception 'a save without a time zone changed it';
  end if;
  if not exists (
    select 1 from public.audit_log
     where record_id = v_event::text and table_name = 'events' and changes ->> 'source' = 'dates'
       and (changes ->> 'event_dates_removed')::int = 1 and (changes ->> 'event_dates_added')::int = 1
  ) then
    raise exception 'the save wrote no audit row';
  end if;

  -- 5. Only the server may call it.
  if has_function_privilege('authenticated', 'public.fn_replace_event_schedule(uuid, uuid, jsonb, text, text)', 'execute')
     or has_function_privilege('anon', 'public.fn_replace_event_schedule(uuid, uuid, jsonb, text, text)', 'execute') then
    raise exception 'browser roles can call fn_replace_event_schedule';
  end if;
end;
$$;
rollback;
