-- TICK-574: saving an event's schedule deleted every session and inserted
-- new ones as separate calls, and never checked the delete. A session that a
-- day-specific ticket type points at (ticket_types.admission_date_id) cannot
-- be deleted, so the delete failed quietly, the insert still ran, and the
-- event ended up with both the old and the new sessions. A failure after the
-- delete could leave an event with no sessions at all.
--
-- fn_replace_event_schedule does the whole save in one transaction:
--   * a session that is saved unchanged keeps its id, so day tickets stay
--     linked to it;
--   * a session that a ticket type uses cannot be moved or removed: the save
--     is refused with admission_date_in_use and nothing changes;
--   * the event's start is the earliest session start and its end the latest
--     session end (the old dates endpoint used the last row's end);
--   * the audit row is written in the same transaction.
-- Service role only: the API routes check the caller first.

create or replace function public.fn_replace_event_schedule(
  p_event_id uuid,
  p_actor_id uuid,
  p_dates jsonb,
  p_tz text default null,
  p_source text default 'schedule'
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_event public.events%rowtype;
  v_starts timestamptz[];
  v_ends timestamptz[];
  v_kept uuid[];
  v_add_starts timestamptz[];
  v_add_ends timestamptz[];
  v_in_use integer;
  v_removed integer;
  v_start timestamptz;
  v_end timestamptz;
  v_tz text;
  v_dates jsonb;
begin
  if p_dates is null or jsonb_typeof(p_dates) <> 'array' or jsonb_array_length(p_dates) = 0 then
    raise exception 'schedule_dates_required' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_dates) d
     where jsonb_typeof(d) <> 'object'
        or nullif(trim(coalesce(d ->> 'starts_at', '')), '') is null
        or nullif(trim(coalesce(d ->> 'ends_at', '')), '') is null
  ) then
    raise exception 'schedule_date_invalid' using errcode = '22023';
  end if;

  -- A badly formed time raises here, before anything is written.
  select array_agg((d ->> 'starts_at')::timestamptz order by n),
         array_agg((d ->> 'ends_at')::timestamptz order by n)
    into v_starts, v_ends
    from jsonb_array_elements(p_dates) with ordinality t(d, n);

  if exists (select 1 from unnest(v_starts, v_ends) r(s, e) where e <= s) then
    raise exception 'schedule_date_range_invalid' using errcode = '22023';
  end if;

  select * into v_event from public.events where id = p_event_id for update;
  if not found then
    raise exception 'event_not_found' using errcode = 'P0002';
  end if;
  perform 1 from public.event_dates where event_id = p_event_id for update;

  -- Pair each incoming session with an existing one that has exactly the same
  -- start and end (the nth copy with the nth copy, if a time repeats). Those
  -- are kept as they are; everything else is removed or added.
  with incoming as (
    select s, e, row_number() over (partition by s, e order by n) as k
      from unnest(v_starts, v_ends) with ordinality r(s, e, n)
  ), existing as (
    select ed.id, ed.starts_at as s, ed.ends_at as e,
           row_number() over (partition by ed.starts_at, ed.ends_at order by ed.created_at, ed.id) as k
      from public.event_dates ed
     where ed.event_id = p_event_id
  )
  select coalesce(array_agg(x.id), '{}')
    into v_kept
    from existing x
    join incoming i on i.s = x.s and i.e = x.e and i.k = x.k;

  with incoming as (
    select s, e, n, row_number() over (partition by s, e order by n) as k
      from unnest(v_starts, v_ends) with ordinality r(s, e, n)
  ), existing as (
    select ed.starts_at as s, ed.ends_at as e,
           row_number() over (partition by ed.starts_at, ed.ends_at order by ed.created_at, ed.id) as k
      from public.event_dates ed
     where ed.event_id = p_event_id
  )
  select coalesce(array_agg(i.s order by i.n), '{}'), coalesce(array_agg(i.e order by i.n), '{}')
    into v_add_starts, v_add_ends
    from incoming i
   where not exists (select 1 from existing x where x.s = i.s and x.e = i.e and x.k = i.k);

  -- A session that a day ticket is valid for stays exactly as it is.
  select count(*) into v_in_use
    from public.event_dates ed
   where ed.event_id = p_event_id
     and not (ed.id = any (v_kept))
     and exists (
       select 1 from public.ticket_types tt
        where tt.event_id = ed.event_id and tt.admission_date_id = ed.id
     );
  if v_in_use > 0 then
    raise exception 'admission_date_in_use'
      using errcode = '23503',
            detail = format('%s session(s) that day-specific ticket types use would be moved or removed.', v_in_use);
  end if;

  delete from public.event_dates ed
   where ed.event_id = p_event_id
     and not (ed.id = any (v_kept));
  get diagnostics v_removed = row_count;

  insert into public.event_dates (event_id, starts_at, ends_at)
  select p_event_id, s, e from unnest(v_add_starts, v_add_ends) r(s, e);

  select min(s), max(e) into v_start, v_end from unnest(v_starts, v_ends) r(s, e);
  v_tz := coalesce(nullif(trim(coalesce(p_tz, '')), ''), v_event.tz);

  update public.events
     set starts_at = v_start, ends_at = v_end, tz = v_tz
   where id = p_event_id;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    v_event.org_id, p_actor_id, 'events', p_event_id::text, 'update'::public.audit_action,
    jsonb_build_object(
      'source', coalesce(p_source, 'schedule'),
      'starts_at', v_start,
      'ends_at', v_end,
      'tz', v_tz,
      'event_dates_count', cardinality(v_starts),
      'event_dates_kept', cardinality(v_kept),
      'event_dates_added', cardinality(v_add_starts),
      'event_dates_removed', v_removed
    )
  );

  select coalesce(jsonb_agg(jsonb_build_object('id', ed.id, 'starts_at', ed.starts_at, 'ends_at', ed.ends_at)
                            order by ed.starts_at, ed.ends_at, ed.id), '[]'::jsonb)
    into v_dates
    from public.event_dates ed
   where ed.event_id = p_event_id;

  return jsonb_build_object(
    'event', jsonb_build_object('id', v_event.id, 'org_id', v_event.org_id, 'starts_at', v_start, 'ends_at', v_end, 'tz', v_tz),
    'dates', v_dates
  );
end;
$function$;

comment on function public.fn_replace_event_schedule(uuid, uuid, jsonb, text, text) is
  'TICK-574: replace an event''s sessions, start/end and audit row in one transaction. Keeps unchanged sessions (and their ids); refuses to move or remove a session a day ticket uses. Service role only.';

revoke all on function public.fn_replace_event_schedule(uuid, uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.fn_replace_event_schedule(uuid, uuid, jsonb, text, text) to service_role;
