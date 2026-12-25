-- TICK-535: cap ticket sales at the venue's licensed capacity.
--
-- The organiser records the venue's licensed capacity for each event
-- (events.licensed_capacity). Every ticket sold, free claimed or issued from
-- the guestlist comes out of a ticket type's quota, and each sale path
-- already refuses to go past a quota. So keeping the event's ticket type
-- quotas, added together, at or below the licensed capacity stops total
-- sales from going over it.
--
-- Enforced in the database, so every write path (organiser wizard, event
-- editor, ticket-types API, super admin, guestlist) is covered:
--   * adding or growing a ticket type past the capacity is refused;
--   * lowering the capacity below the quotas already set is refused.
-- Events with no licensed capacity recorded (null) are not capped, as today.

alter table public.events
  add column if not exists licensed_capacity integer;

alter table public.events
  drop constraint if exists events_licensed_capacity_check;
alter table public.events
  add constraint events_licensed_capacity_check
  check (licensed_capacity is null or licensed_capacity > 0);

comment on column public.events.licensed_capacity is
  'TICK-535: the venue''s licensed capacity for this event. Ticket type quotas added together may not exceed it (app.enforce_event_licensed_capacity). Null = not capped.';

create or replace function app.enforce_event_licensed_capacity()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare
  v_event_id uuid;
  v_capacity integer;
  v_total bigint;
begin
  if tg_table_name = 'events' then
    v_event_id := new.id;
    v_capacity := new.licensed_capacity;
    -- No cap, or a zero or negative one that the check constraint rejects
    -- with its own clearer error.
    if v_capacity is null or v_capacity <= 0 then
      return new;
    end if;
    select coalesce(sum(tt.quota), 0) into v_total
      from public.ticket_types tt
     where tt.event_id = v_event_id;
  else
    v_event_id := new.event_id;
    -- Lock the event row so two ticket types added at once can't both slip
    -- under the cap.
    select e.licensed_capacity into v_capacity
      from public.events e
     where e.id = v_event_id
       for update;
    if v_capacity is null then
      return new;
    end if;
    select coalesce(sum(tt.quota), 0) into v_total
      from public.ticket_types tt
     where tt.event_id = v_event_id
       and tt.id <> new.id;
    v_total := v_total + coalesce(new.quota, 0);
  end if;

  if v_total > v_capacity then
    raise exception 'licensed_capacity_exceeded'
      using errcode = 'P0001',
            detail = format('Ticket quantities add up to %s, above the licensed capacity of %s.', v_total, v_capacity),
            hint = v_capacity::text;
  end if;

  return new;
end;
$function$;

revoke all on function app.enforce_event_licensed_capacity() from public, anon, authenticated;

drop trigger if exists ticket_types_licensed_capacity on public.ticket_types;
create trigger ticket_types_licensed_capacity
  before insert or update of quota, event_id on public.ticket_types
  for each row execute function app.enforce_event_licensed_capacity();

drop trigger if exists events_licensed_capacity on public.events;
create trigger events_licensed_capacity
  before insert or update of licensed_capacity on public.events
  for each row execute function app.enforce_event_licensed_capacity();
