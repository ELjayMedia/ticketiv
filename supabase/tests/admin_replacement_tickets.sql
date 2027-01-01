-- A partial refund voids its ticket; the owner can then issue one free
-- replacement. Isolated database only; rolls back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_org uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_owner uuid := gen_random_uuid();
  v_support uuid := gen_random_uuid();
  v_venue uuid;
  v_event uuid := gen_random_uuid();
  v_tt uuid := gen_random_uuid();
  v_order uuid := gen_random_uuid();
  v_item uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_pay uuid;
  v_before jsonb;
  v_new record;
  v_row record;
  v_ledger integer;
  v_case record;
  v_msg text;
begin
  -- As the app's server client calls it.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into auth.users (id, email, aud, role, instance_id)
  select u, 'repl-' || u || '@example.test', 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'
  from unnest(array[v_buyer, v_owner, v_support]) u;
  insert into public.admin_users (user_id, role_tier, active)
  values (v_owner, 'super_admin', true), (v_support, 'support_admin', true);
  insert into public.organizations (id, name, slug, default_currency) values (v_org, 'Repl promoter', 'repl-' || v_org, 'ZAR');
  v_venue := public.fn_get_or_create_venue('Repl Hall ' || left(v_org::text, 8), 'Mbabane', null, 'Africa/Mbabane', null);
  insert into public.events (id, org_id, venue_id, title, slug, status, visibility, starts_at, ends_at, licensed_capacity)
  values (v_event, v_org, v_venue, 'Repl Night', 'repl-' || v_event, 'draft', 'public', now() + interval '5 days', now() + interval '5 days 4 hours', 2);
  insert into public.ticket_types (id, event_id, name, price_cents, currency, quota, sales_status)
  values (v_tt, v_event, 'GA', 50000, 'ZAR', 2, 'on_sale');
  insert into public.orders (id, org_id, buyer_id, buyer_email, buyer_phone, total_cents, currency, status, subtotal_cents, channel, item_count, hold_expires_at)
  values (v_order, v_org, v_buyer, 'repl-buyer@example.test', '+26876000000', 0, 'ZAR', 'pending', 0, 'online', 2, now() + interval '10 minutes');
  insert into public.order_items (id, order_id, ticket_type_id, ticket_code, status)
  values (v_item, v_order, v_tt, 'RPL-' || left(v_item::text, 8), 'pending'), (v_other, v_order, v_tt, 'RPL-' || left(v_other::text, 8), 'pending');
  select completed_payment_id into v_pay from public.fn_complete_order_payment(v_order, 'paystack', 'repl-' || v_order, 100000, 'ZAR');

  -- 1. R100 back on a R500 ticket voids that ticket and only that ticket.
  insert into public.refunds (payment_id, amount_cents, currency, type, status, provider_payload)
  values (v_pay, 10000, 'ZAR', 'partial', 'processed',
          jsonb_build_object('items', jsonb_build_array(jsonb_build_object('order_item_id', v_item, 'amount_cents', 10000, 'currency', 'ZAR'))));
  if (select status from public.order_items where id = v_item) <> 'refunded'
     or (select status from public.order_items where id = v_other) <> 'issued' then
    raise exception 'partial refund did not void exactly its own ticket';
  end if;

  -- 2. Who and what is refused.
  for v_case in select * from (values
    (v_item, v_support, 'A good long reason', 'owner_required'),
    (v_item, v_buyer, 'A good long reason', 'owner_required'),
    (v_item, null::uuid, 'A good long reason', 'owner_required'),
    (v_item, v_owner, 'short', 'reason_required'),
    (v_other, v_owner, 'A good long reason', 'ticket_not_refunded'),
    (gen_random_uuid(), v_owner, 'A good long reason', 'ticket_not_found')) t(item, actor, reason, expected)
  loop
    begin
      perform * from public.admin_issue_replacement_ticket(v_case.item, v_case.actor, v_case.reason);
      v_msg := 'allowed';
    exception when others then v_msg := sqlerrm; end;
    if v_msg <> v_case.expected then raise exception 'expected %, got %', v_case.expected, v_msg; end if;
  end loop;

  -- 3. The owner issues one: same person and type, free, old order untouched.
  select to_jsonb(o) into v_before from public.orders o where id = v_order;
  select count(*) into v_ledger from public.ledger_entries where org_id = v_org;
  select * into v_new from public.admin_issue_replacement_ticket(v_item, v_owner, 'Refunded part of the price by agreement');
  select o.status, o.channel, o.total_cents, coalesce(o.platform_fee_cents, 0) as fee, o.currency, o.buyer_id, o.buyer_email, o.buyer_phone,
         i.status as item_status, i.ticket_type_id, i.ticket_code
    into v_row
    from public.orders o join public.order_items i on i.order_id = o.id
   where o.id = v_new.new_order_id and i.id = v_new.new_order_item_id;
  if (v_row.status::text, v_row.channel::text, v_row.total_cents, v_row.fee, v_row.currency, v_row.buyer_id, v_row.buyer_email, v_row.buyer_phone, v_row.item_status::text, v_row.ticket_type_id, v_row.ticket_code)
     is distinct from ('paid', 'comp', 0, 0, 'ZAR', v_buyer, 'repl-buyer@example.test', '+26876000000', 'issued', v_tt, v_new.new_ticket_code) then
    raise exception 'wrong replacement: %', v_row;
  end if;
  if v_before is distinct from (select to_jsonb(o) from public.orders o where id = v_order)
     or (select status from public.order_items where id = v_item) <> 'refunded'
     or v_ledger <> (select count(*) from public.ledger_entries where org_id = v_org) then
    raise exception 'the refunded order, old ticket or ledger changed';
  end if;
  if not exists (select 1 from public.audit_log where actor_id = v_owner and changes->>'action' = 'issue_replacement_ticket' and changes->>'order_id' = v_order::text) then
    raise exception 'no audit row';
  end if;

  -- The code generator works again, and so does reissuing a valid ticket.
  if v_new.new_ticket_code !~ '^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$' then
    raise exception 'bad code format: %', v_new.new_ticket_code;
  end if;
  v_msg := public.admin_reissue_ticket_code(v_new.new_order_item_id);
  if v_msg = v_new.new_ticket_code or v_msg is distinct from (select ticket_code from public.order_items where id = v_new.new_order_item_id) then
    raise exception 'reissue did not change the code';
  end if;

  -- 4. Once only.
  begin
    perform * from public.admin_issue_replacement_ticket(v_item, v_owner, 'Clicked a second time');
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm; end;
  if v_msg <> 'ticket_already_replaced' then raise exception 'second replacement: %', v_msg; end if;

  -- 5. Quota 2 is full again, so a second refunded ticket needs its own seat.
  insert into public.refunds (payment_id, amount_cents, currency, type, status, provider_payload)
  values (v_pay, 10000, 'ZAR', 'partial', 'processed',
          jsonb_build_object('items', jsonb_build_array(jsonb_build_object('order_item_id', v_other, 'amount_cents', 10000, 'currency', 'ZAR'))));
  update public.ticket_types set quota = 1 where id = v_tt;
  begin
    perform * from public.admin_issue_replacement_ticket(v_other, v_owner, 'No room left for this one');
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm; end;
  if v_msg <> 'sold_out' then raise exception 'over quota: %', v_msg; end if;
  update public.ticket_types set quota = 2 where id = v_tt;

  -- 6. A different address with no account: a guest order, nothing copied over.
  select * into v_new from public.admin_issue_replacement_ticket(v_other, v_owner, 'Give it to their friend instead', ' Friend@Example.test ');
  select buyer_id, buyer_email, buyer_phone into v_row from public.orders where id = v_new.new_order_id;
  if (v_row.buyer_id, v_row.buyer_email, v_row.buyer_phone) is distinct from (null::uuid, 'friend@example.test', null::text) then
    raise exception 'wrong recipient: %', v_row;
  end if;

  -- 7. Not after the event, and never from a browser session.
  delete from public.ticket_replacements where voided_order_item_id = v_other;
  update public.events set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day' where id = v_event;
  begin
    perform * from public.admin_issue_replacement_ticket(v_other, v_owner, 'The show is already over');
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm; end;
  if v_msg <> 'event_closed' then raise exception 'after the event: %', v_msg; end if;
  if has_function_privilege('authenticated', 'public.admin_issue_replacement_ticket(uuid,uuid,text,text)', 'execute')
     or has_function_privilege('anon', 'public.admin_issue_replacement_ticket(uuid,uuid,text,text)', 'execute')
     or has_table_privilege('authenticated', 'public.ticket_replacements', 'select')
     or has_table_privilege('anon', 'public.ticket_replacements', 'select') then
    raise exception 'replacement tickets are reachable from a browser session';
  end if;
  raise notice 'replacement tickets: all checks passed';
end $$;
rollback;
