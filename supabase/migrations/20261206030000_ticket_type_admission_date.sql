-- Additive foundation for single-session QR admission. Existing ticket types
-- keep their event-wide rules. No existing tickets are assigned to a date.
alter table public.event_dates
  add constraint event_dates_event_and_id_key unique (event_id, id);

alter table public.ticket_types
  add column admission_date_id uuid,
  add constraint ticket_types_admission_date_same_event
    foreign key (event_id, admission_date_id) references public.event_dates (event_id, id);

create index ticket_types_admission_date_idx on public.ticket_types (admission_date_id)
  where admission_date_id is not null;

-- Validity is fixed at creation. This also prevents a previously cached
-- legacy ticket from becoming day-scoped after it has been downloaded.
create function public.enforce_ticket_type_admission_date()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.admission_date_id is distinct from old.admission_date_id then
      raise exception 'ticket_type_admission_date_locked' using errcode = '23514';
    end if;
  elsif new.admission_date_id is not null then
    -- Application callers enter through PostgREST's authenticator.
    if session_user not in ('postgres', 'supabase_admin')
      and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
      raise exception 'ticket_type_admission_date_service_only' using errcode = '42501';
    end if;
    -- Serialize introduction of a scope with editing its session window.
    perform 1 from public.event_dates where id = new.admission_date_id for update;
  end if;
  if new.admission_date_id is not null and new.is_reserved_seating then
    raise exception 'admission_date_reserved_seating_not_supported' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_ticket_type_admission_date() from public, anon, authenticated;
create trigger trg_ticket_type_admission_date_guard
  before insert or update of admission_date_id, is_reserved_seating on public.ticket_types
  for each row execute function public.enforce_ticket_type_admission_date();

create function public.enforce_scoped_admission_date_bounds()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if (new.starts_at, new.ends_at) is distinct from (old.starts_at, old.ends_at)
    and exists (select 1 from public.ticket_types where admission_date_id = old.id) then
    raise exception 'admission_date_schedule_locked' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_scoped_admission_date_bounds() from public, anon, authenticated;
create trigger trg_scoped_admission_date_bounds
  before update of starts_at, ends_at on public.event_dates
  for each row execute function public.enforce_scoped_admission_date_bounds();

-- Server-side rule: the interval (in instants, not the phone's calendar)
-- includes its start and excludes its end. An overnight session therefore
-- remains valid after midnight until its actual end. Missing bounds fail closed.
create function public.ticket_admission_date_allows(p_starts_at timestamptz, p_ends_at timestamptz, p_now timestamptz)
returns boolean language sql immutable set search_path = ''
as $$
  select coalesce(p_now >= p_starts_at and p_now < p_ends_at, false);
$$;
revoke all on function public.ticket_admission_date_allows(timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.ticket_admission_date_allows(timestamptz, timestamptz, timestamptz) to service_role;

-- Keep the same authorized QR worker and its legacy behaviour. No client
-- time override is accepted for scoped admission, including service replays.
CREATE OR REPLACE FUNCTION "public"."fn_scan_ticket_unchecked"("p_ticket_code" "text", "p_event_id" "uuid", "p_scanned_by" "uuid", "p_device_id" "uuid" DEFAULT NULL::"uuid", "p_session_id" "uuid" DEFAULT NULL::"uuid", "p_gate" "text" DEFAULT NULL::"text", "p_scanned_at" timestamp with time zone DEFAULT "now"(), "p_attempt_id" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_org_id uuid; v_authorized boolean := false; v_item record; v_scan_id uuid; v_existing record;
  v_effective_scan_time timestamptz := now();
begin
  if p_attempt_id is not null then
    select s.* into v_existing
    from public.scans s
    left join public.order_items oi on oi.id = s.order_item_id
    left join public.ticket_types tt on tt.id = oi.ticket_type_id
    where s.request_hash = p_attempt_id and s.event_id = p_event_id
      and s.ticket_code = p_ticket_code and tt.admission_date_id is null
    limit 1;
    if found then
      return jsonb_build_object('outcome',v_existing.outcome,'valid',v_existing.outcome='valid','message','Already processed','scan_id',v_existing.id,'order_item_id',v_existing.order_item_id,'idempotent',true);
    end if;
  end if;

  select e.org_id into v_org_id from public.events e where e.id = p_event_id;
  if v_org_id is null then return jsonb_build_object('outcome','error','valid',false,'message','Event not found'); end if;

  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' and p_scanned_by is distinct from auth.uid() then
    return jsonb_build_object('outcome','unauthorized','valid',false,'message','Not authorized to scan for this event');
  end if;

  if coalesce(auth.jwt() ->> 'role', '') = 'service_role'
     and p_scanned_at between now() - interval '7 days' and now() + interval '5 minutes' then
    v_effective_scan_time := p_scanned_at;
  end if;

  if exists (select 1 from public.admin_users where user_id = p_scanned_by and active = true) then v_authorized := true; end if;
  if not v_authorized and exists (
    select 1 from public.org_members
    where org_id = v_org_id and user_id = p_scanned_by
      and role in ('admin','organizer','organizer_owner','organizer_admin','organizer_staff','scanner')
  ) then v_authorized := true; end if;
  if not v_authorized and exists (
    select 1 from public.event_staff
    where event_id = p_event_id and user_id = p_scanned_by and active = true
      and role in ('admin','organizer_admin','organizer_staff','scanner','organizer_scanner')
  ) then v_authorized := true; end if;
  if not v_authorized and p_device_id is not null and p_session_id is not null and exists (
    select 1
    from public.device_sessions ds
    join public.devices d on d.id = ds.device_id
    where ds.id = p_session_id
      and ds.device_id = p_device_id
      and ds.user_id = p_scanned_by
      and ds.ended_at is null
      and d.org_id = v_org_id
      and d.event_id = p_event_id
      and d.device_role in ('organizer_scanner','organizer_kiosk')
  ) then
    v_authorized := true;
    update public.devices set last_seen_at = now() where id = p_device_id;
  end if;

  if not v_authorized then return jsonb_build_object('outcome','unauthorized','valid',false,'message','Not authorized to scan for this event'); end if;

  select oi.id, oi.status, oi.checked_in_at, oi.revoked_at, oi.refunded_at,
         tt.event_id as tt_event_id, tt.name as ticket_type_name, tt.admission_date_id,
         ed.starts_at as admission_starts_at, ed.ends_at as admission_ends_at, o.status as order_status
  into v_item
  from public.order_items oi
  join public.ticket_types tt on tt.id = oi.ticket_type_id
  left join public.event_dates ed on ed.id = tt.admission_date_id and ed.event_id = tt.event_id
  join public.orders o on o.id = oi.order_id
  where oi.ticket_code = p_ticket_code
  for update of oi;

  if not found then
    insert into public.scans(event_id,ticket_code,outcome,device_id,device_session_id,gate,scanned_at,notes,request_hash)
    values(p_event_id,p_ticket_code,'invalid',p_device_id,p_session_id,p_gate,v_effective_scan_time,'Ticket code not found',p_attempt_id)
    returning id into v_scan_id;
    return jsonb_build_object('outcome','not_found','valid',false,'message','Ticket not found','scan_id',v_scan_id);
  end if;
  if v_item.tt_event_id <> p_event_id then
    insert into public.scans(event_id,order_item_id,ticket_code,outcome,device_id,device_session_id,gate,scanned_at,notes,request_hash)
    values(p_event_id,v_item.id,p_ticket_code,'wrong_event',p_device_id,p_session_id,p_gate,v_effective_scan_time,'Ticket belongs to a different event',p_attempt_id)
    returning id into v_scan_id;
    return jsonb_build_object('outcome','wrong_event','valid',false,'message','Ticket is for a different event','scan_id',v_scan_id,'order_item_id',v_item.id);
  end if;
  if v_item.order_status <> 'paid' then
    return jsonb_build_object('outcome','not_paid','valid',false,'message','Order has not been paid','order_item_id',v_item.id);
  end if;
  if v_item.status = 'refunded' or v_item.refunded_at is not null then
    return jsonb_build_object('outcome','refunded','valid',false,'message','Ticket has been refunded','order_item_id',v_item.id);
  end if;
  if v_item.status = 'revoked' or v_item.revoked_at is not null then
    return jsonb_build_object('outcome','revoked','valid',false,'message','Ticket has been revoked','order_item_id',v_item.id);
  end if;
  if v_item.admission_date_id is not null then
    v_effective_scan_time := now();
    if not public.ticket_admission_date_allows(v_item.admission_starts_at, v_item.admission_ends_at, v_effective_scan_time) then
      return jsonb_build_object('outcome','wrong_day','valid',false,'message','This ticket is valid only for its scheduled day','order_item_id',v_item.id);
    end if;
  end if;
  if v_item.status = 'checked_in' or v_item.checked_in_at is not null then
    return jsonb_build_object('outcome','duplicate','valid',false,'message','Ticket was already scanned','order_item_id',v_item.id,'checked_in_at',v_item.checked_in_at);
  end if;

  insert into public.scans(event_id,order_item_id,ticket_code,outcome,device_id,device_session_id,gate,scanned_at,request_hash)
  values(p_event_id,v_item.id,p_ticket_code,'valid',p_device_id,p_session_id,p_gate,v_effective_scan_time,p_attempt_id)
  returning id into v_scan_id;

  update public.order_items
  set status='checked_in', checked_in_at=v_effective_scan_time, updated_at=now()
  where id=v_item.id;

  return jsonb_build_object('outcome','validated','valid',true,'message','Ticket validated','scan_id',v_scan_id,'order_item_id',v_item.id,'ticket_type_name',v_item.ticket_type_name,'checked_in_at',v_effective_scan_time);
exception when unique_violation then
  return jsonb_build_object('outcome','duplicate','valid',false,'message','Ticket was already scanned (concurrent)','order_item_id',v_item.id);
end;
$$;
