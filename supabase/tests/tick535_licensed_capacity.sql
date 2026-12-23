-- TICK-535: ticket type quotas can't add up to more than the event's
-- licensed capacity. Run against an ISOLATED database only; rolls back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_org uuid; v_venue uuid; v_event uuid; v_other uuid;
  v_tt1 uuid; v_tt2 uuid;
  v_err text;
  owner_u uuid := gen_random_uuid();
begin
  insert into public.organizations (name, slug) values ('LC Org', 'lc-org-' || left(owner_u::text, 8)) returning id into v_org;
  insert into public.venues (name, slug, city, capacity) values ('LC Theatre', 'lc-theatre-' || left(owner_u::text, 8), 'Mbabane', 250) returning id into v_venue;
  insert into public.events (org_id, venue_id, title, slug, status, visibility, starts_at, licensed_capacity)
    values (v_org, v_venue, 'LC Night', 'lc-night-' || left(owner_u::text, 8), 'draft', 'private', now() + interval '30 days', 200)
    returning id into v_event;

  -- Within the cap: 150 general + 50 free (all types together, free included).
  insert into public.ticket_types (event_id, name, price_cents, currency, quota) values (v_event, 'General', 10000, 'SZL', 150) returning id into v_tt1;
  insert into public.ticket_types (event_id, name, price_cents, currency, quota) values (v_event, 'Free', 0, 'SZL', 50) returning id into v_tt2;

  -- One more ticket type would go over 200.
  begin
    insert into public.ticket_types (event_id, name, price_cents, currency, quota) values (v_event, 'VIP', 30000, 'SZL', 1);
    raise exception 'expected licensed_capacity_exceeded on insert';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err <> 'licensed_capacity_exceeded' then raise; end if;
  end;

  -- A zero-quota type is still fine.
  insert into public.ticket_types (event_id, name, price_cents, currency, quota) values (v_event, 'Waitlist', 0, 'SZL', 0);

  -- Growing an existing type past the cap is refused; shrinking is fine.
  begin
    update public.ticket_types set quota = 151 where id = v_tt1;
    raise exception 'expected licensed_capacity_exceeded on update';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err <> 'licensed_capacity_exceeded' then raise; end if;
  end;
  update public.ticket_types set quota = 140 where id = v_tt1;

  -- Lowering the cap below the quotas already set is refused (140 + 50 = 190).
  begin
    update public.events set licensed_capacity = 189 where id = v_event;
    raise exception 'expected licensed_capacity_exceeded on events update';
  exception when others then
    get stacked diagnostics v_err = message_text;
    if v_err <> 'licensed_capacity_exceeded' then raise; end if;
  end;
  update public.events set licensed_capacity = 190 where id = v_event;

  -- The cap must be positive.
  begin
    update public.events set licensed_capacity = 0 where id = v_event;
    raise exception 'expected check violation for zero capacity';
  exception when check_violation then null;
  end;

  -- Clearing the cap lifts it, as for events that never had one.
  update public.events set licensed_capacity = null where id = v_event;
  insert into public.ticket_types (event_id, name, price_cents, currency, quota) values (v_event, 'Late', 5000, 'SZL', 1000);

  -- Events without a licensed capacity are not capped.
  insert into public.events (org_id, venue_id, title, slug, status, visibility, starts_at)
    values (v_org, v_venue, 'LC Open', 'lc-open-' || left(owner_u::text, 8), 'draft', 'private', now() + interval '31 days')
    returning id into v_other;
  insert into public.ticket_types (event_id, name, price_cents, currency, quota) values (v_other, 'General', 10000, 'SZL', 100000);

  raise notice 'TICK-535 licensed capacity: all checks passed';
end;
$$;
rollback;
