-- Isolated release-gate fixture; nothing is persisted and no delivery runs.
begin;
-- Mirror PostgREST's service-role JWT; leave every ticket mutation trigger on.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare
  v_org uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_venue uuid;
  v_free uuid := gen_random_uuid();
  v_free_phone uuid := gen_random_uuid();
  v_phone_buyer uuid := gen_random_uuid();
  v_phone_order uuid;
  v_phone text := '+26876123456';
  v_paid uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_order uuid;
  v_claim uuid := gen_random_uuid();
  v_email text := 'tick509-' || gen_random_uuid()::text || '@example.test';
  v_item jsonb := jsonb_build_array(jsonb_build_object('ticketTypeId', v_free, 'quantity', 1));
begin
  if auth.jwt()->>'role' is distinct from 'service_role' then
    raise exception 'fixture is missing its service-role JWT context';
  end if;
  if has_table_privilege('authenticated', 'public.complimentary_order_claims', 'insert')
    or has_table_privilege('anon', 'public.complimentary_order_claims', 'select')
    or has_function_privilege('authenticated', 'public.fn_claim_complimentary_delivery(uuid)', 'execute') then
    raise exception 'pilot idempotency and delivery must not be browser-accessible';
  end if;
  if has_function_privilege('anon', 'public.fn_claim_complimentary_order(uuid,uuid,text,jsonb,uuid,text)', 'execute')
    or has_function_privilege('authenticated', 'public.fn_claim_complimentary_order(uuid,uuid,text,jsonb,uuid,text)', 'execute')
    or not has_function_privilege('service_role', 'public.fn_claim_complimentary_order(uuid,uuid,text,jsonb,uuid,text)', 'execute') then
    raise exception 'free claim must be service-role only';
  end if;

  insert into auth.users (id, email, aud, role, instance_id, is_anonymous)
    values (v_buyer, null, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', true),
           (v_phone_buyer, null, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000', true);
  insert into public.organizations(id,name,slug) values(v_org,'TICK-509 test','tick509-org-'||v_org);
  v_venue := public.fn_get_or_create_venue('TICK-509 Hall ' || left(v_event::text, 8), 'Mbabane', null, 'Africa/Mbabane', null);
  insert into public.events(id,org_id,venue_id,title,slug,status,visibility,starts_at,ends_at)
    values(v_event,v_org,v_venue,'TICK-509 test','tick509-event-'||v_event,'draft','public',now()+interval '1 day',now()+interval '25 hours');
  insert into public.ticket_types(id,event_id,name,price_cents,quota,sales_status)
    values (v_free,v_event,'Free',0,1,'on_sale'),(v_paid,v_event,'Paid',5000,10,'on_sale'),
           (v_free_phone,v_event,'Free (phone)',0,1,'on_sale');
  update public.events set status = 'published' where id = v_event;

  begin
    perform public.fn_claim_complimentary_order(v_event,v_buyer,null,v_item,v_claim,null);
    raise exception 'claim without any contact accepted';
  exception when raise_exception then
    if sqlerrm <> 'buyer_contact_required' then raise; end if;
  end;
  begin
    perform public.fn_claim_complimentary_order(v_event,v_buyer,'broken-address',v_item,v_claim);
    raise exception 'malformed email accepted';
  exception when raise_exception then
    if sqlerrm <> 'valid_buyer_email_required' then raise; end if;
  end;
  begin
    perform public.fn_claim_complimentary_order(v_event,v_buyer,v_email,
      v_item || jsonb_build_array(jsonb_build_object('ticketTypeId',v_paid,'quantity',1)),v_claim);
    raise exception 'mixed cart accepted';
  exception when raise_exception then
    if sqlerrm <> 'free_checkout_price_changed' then raise; end if;
  end;
  if exists (select 1 from public.orders where buyer_id = v_buyer) then
    raise exception 'failure left a pending order';
  end if;

  v_order := public.fn_claim_complimentary_order(v_event,v_buyer,v_email,v_item,v_claim);
  if not exists (select 1 from public.orders where id = v_order and buyer_id = v_buyer
    and buyer_email = v_email and total_cents = 0 and status = 'paid')
    or (select count(*) from public.order_items where order_id = v_order
      and holder_email = v_email and status = 'issued') <> 1 then
    raise exception 'free order did not issue the correct ticket';
  end if;
  if exists (select 1 from public.payments where order_id = v_order)
    or exists (select 1 from public.payment_attempts where order_id = v_order)
    or exists (select 1 from public.ledger_entries where order_id = v_order) then
    raise exception 'free order created money-path records';
  end if;
  if (select count(*) from public.payment_outbox where order_id = v_order and payment_id is null and topic = 'ticket_delivery') <> 1 then
    raise exception 'expected one transactional email delivery entry';
  end if;

  if public.fn_claim_complimentary_order(v_event,v_buyer,v_email,v_item,v_claim) <> v_order then
    raise exception 'identical request did not return the original order';
  end if;
  begin
    perform public.fn_claim_complimentary_order(v_event,v_buyer,'different@example.test',v_item,v_claim);
    raise exception 'changed request reused the old order';
  exception when raise_exception then
    if sqlerrm <> 'free_checkout_claim_conflict' then raise; end if;
  end;
  if (select count(*) from public.fn_claim_complimentary_delivery(v_order)) <> 1 then
    raise exception 'expected one scoped delivery lease';
  end if;
  if (select count(*) from public.fn_claim_complimentary_delivery(v_order)) <> 0 then
    raise exception 'duplicate delivery claim created a second lease';
  end if;

  begin
    perform public.fn_claim_complimentary_order(v_event,v_buyer,v_email,v_item,gen_random_uuid());
    raise exception 'sold-out cart issued again';
  exception when raise_exception then
    if sqlerrm not like 'sold_out:%' then raise; end if;
  end;

  -- A cellphone alone is enough: no email on the order, ticket held by phone.
  v_phone_order := public.fn_claim_complimentary_order(v_event,v_phone_buyer,null,
    jsonb_build_array(jsonb_build_object('ticketTypeId', v_free_phone, 'quantity', 1)),gen_random_uuid(),v_phone);
  if not exists (select 1 from public.orders where id = v_phone_order and buyer_id = v_phone_buyer
    and buyer_email is null and buyer_phone = v_phone and total_cents = 0 and status = 'paid')
    or (select count(*) from public.order_items where order_id = v_phone_order and status = 'issued') <> 1 then
    raise exception 'phone-only free order did not issue the correct ticket';
  end if;
  if (select count(*) from public.payment_outbox where order_id = v_phone_order and topic = 'ticket_delivery') <> 1 then
    raise exception 'expected one delivery entry for the phone-only order';
  end if;
end $$;
rollback;
