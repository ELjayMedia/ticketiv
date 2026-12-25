-- Isolated CI only. Fixtures and scans are always rolled back.
begin;
do $$
declare
  suffix text := substr(md5(random()::text),1,8);
  org_id uuid := gen_random_uuid();
  event_id uuid := gen_random_uuid();
  other_event_id uuid := gen_random_uuid();
  day_one uuid := gen_random_uuid();
  day_two uuid := gen_random_uuid();
  expired_day uuid := gen_random_uuid();
  foreign_day uuid := gen_random_uuid();
  first_type uuid := gen_random_uuid();
  second_type uuid := gen_random_uuid();
  expired_type uuid := gen_random_uuid();
  legacy_type uuid := gen_random_uuid();
  fixture_order_id uuid := gen_random_uuid();
  first_item uuid := gen_random_uuid();
  second_item uuid := gen_random_uuid();
  expired_item uuid := gen_random_uuid();
  scanner_id uuid := gen_random_uuid();
  first_code text := 'DAY1-' || suffix;
  second_code text := 'DAY2-' || suffix;
  expired_code text := 'EXPIRED-' || suffix;
  result jsonb;
begin
  -- A Friday session that ends on Saturday uses its actual time window.
  assert public.ticket_admission_date_allows(
    '2027-01-01 20:00+02','2027-01-02 02:00+02','2027-01-02 01:30+02'
  ), 'overnight portion should be admitted';
  assert not public.ticket_admission_date_allows(
    '2027-01-01 20:00+02','2027-01-02 02:00+02','2027-01-02 02:00+02'
  ), 'the exact end is excluded';

  insert into auth.users(id,email,aud,role,instance_id) values(scanner_id,'day-scan-'||suffix||'@uat.ticketiv.invalid','authenticated','authenticated','00000000-0000-0000-0000-000000000000');
  insert into public.organizations(id,name,slug) values(org_id,'Day scan test','day-scan-'||suffix);
  insert into public.org_members(org_id,user_id,role) values(org_id,scanner_id,'organizer_owner');
  insert into public.events(id,org_id,title,slug,status) values
    (event_id,org_id,'Admission test','test-admission-'||suffix,'draft'),
    (other_event_id,org_id,'Other event','test-other-'||suffix,'draft');
  insert into public.event_dates(id,event_id,starts_at,ends_at) values
    (day_one,event_id,now()-interval '1 hour',now()+interval '1 hour'),
    (day_two,event_id,now()+interval '23 hours',now()+interval '25 hours'),
    (expired_day,event_id,now()-interval '24 hours',now()-interval '23 hours'),
    (foreign_day,other_event_id,now()-interval '1 hour',now()+interval '1 hour');

  begin
    insert into public.ticket_types(event_id,name,price_cents,quota,currency,admission_date_id)
    values(event_id,'Foreign date',0,10,'SZL',foreign_day);
    raise exception 'cross-event admission date was accepted';
  exception when foreign_key_violation then null;
  end;

  insert into public.ticket_types(id,event_id,name,price_cents,quota,currency,admission_date_id) values
    (first_type,event_id,'Day one',0,10,'SZL',day_one),
    (second_type,event_id,'Day two',0,10,'SZL',day_two),
    (expired_type,event_id,'Past date',0,10,'SZL',expired_day),
    (legacy_type,event_id,'Legacy',0,10,'SZL',null);

  begin
    update public.ticket_types set admission_date_id = day_two where id = legacy_type;
    raise exception 'legacy ticket type was reinterpreted';
  exception when check_violation then null;
  end;

  begin
    update public.event_dates set ends_at = ends_at + interval '1 hour' where id = day_one;
    raise exception 'linked session was edited in place';
  exception when check_violation then null;
  end;

  insert into public.orders(id,org_id,channel,total_cents,subtotal_cents,status,currency,order_currency)
    values(fixture_order_id,org_id,'comp',0,0,'pending','SZL','SZL');
  insert into public.order_items(id,order_id,ticket_type_id,ticket_code,status) values
    (first_item,fixture_order_id,first_type,first_code,'issued'),
    (second_item,fixture_order_id,second_type,second_code,'issued'),
    (expired_item,fixture_order_id,expired_type,expired_code,'issued');
  update public.orders set status='paid' where id = fixture_order_id;

  -- Scan the persisted QR codes, not the pre-insert values: the database
  -- normalizes ticket codes on write, just as it does for real tickets.
  select ticket_code into strict first_code from public.order_items where id = first_item;
  select ticket_code into strict second_code from public.order_items where id = second_item;
  select ticket_code into strict expired_code from public.order_items where id = expired_item;

  perform set_config('request.jwt.claims','{"role":"service_role"}',true);

  result := public.fn_scan_ticket_unchecked(second_code,event_id,scanner_id, p_scanned_at => now()+interval '24 hours');
  assert result->>'outcome' = 'wrong_day', format('wrong day: %s',result);
  assert not exists(select 1 from public.scans where order_item_id = second_item), 'wrong day consumed admission';
  assert (select status from public.order_items where id = second_item) = 'issued', 'wrong day mutated ticket';

  result := public.fn_scan_ticket_unchecked(expired_code,event_id,scanner_id, p_scanned_at => now()-interval '23 hours 30 minutes');
  assert result->>'outcome' = 'wrong_day', format('backdated replay: %s',result);
  result := public.fn_scan_ticket_unchecked(first_code,event_id,scanner_id);
  assert result->>'outcome' = 'validated', format('correct day: %s',result);
  result := public.fn_scan_ticket_unchecked(first_code,event_id,scanner_id);
  assert result->>'outcome' = 'duplicate', format('repeat: %s',result);
  raise notice 'Day-specific QR admission assertions: PASS';
end;
$$;
rollback;
