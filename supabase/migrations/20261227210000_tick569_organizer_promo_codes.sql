-- TICK-569 — organisers create and manage their own promo codes.
--
-- Codes already live in public.price_rules and are enforced at order time by
-- fn_apply_promo_code_to_order (and previewed by fn_preview_promo_code). Until
-- now only the generic super-admin editor could add them. These two RPCs let an
-- organiser manager add, edit and switch off discount codes for one event.
--
-- Money: a code only ever lowers what the buyer pays. Ticketiv's fee is worked
-- out per ticket on the face price (app.recompute_order_totals), so the
-- discount comes off the organiser's share, not the fee. Only discount types
-- can be written here; fees and taxes stay super-admin only.
--
-- Additive: two SECURITY DEFINER functions. No table, policy or existing
-- function changes.

create or replace function public.fn_org_save_promo_code(
  p_org_id uuid,
  p_event_id uuid,
  p_rule_id uuid,
  p_code text,
  p_discount_type text,
  p_value numeric,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_max_redemptions integer,
  p_per_user_limit integer
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_id uuid;
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_type public.price_rule_type;
  v_value numeric(10,2);
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null or not app.is_org_manager(p_org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.events e where e.id = p_event_id and e.org_id = p_org_id) then
    raise exception 'event_not_found' using errcode = 'P0001';
  end if;
  if v_code !~ '^[A-Z0-9_-]{3,32}$' then
    raise exception 'code_invalid' using errcode = 'P0001';
  end if;

  if p_discount_type = 'percent' then
    v_type := 'percent_discount';
    if p_value is null or p_value <= 0 or p_value > 100 then
      raise exception 'percent_invalid' using errcode = 'P0001';
    end if;
    v_value := round(p_value, 2);
  elsif p_discount_type = 'fixed' then
    -- Fixed amounts are stored in cents, as fn_apply_promo_code_to_order reads them.
    v_type := 'absolute_discount';
    if p_value is null or p_value < 1 or p_value > 10000000 then
      raise exception 'amount_invalid' using errcode = 'P0001';
    end if;
    v_value := round(p_value);
  else
    raise exception 'discount_type_invalid' using errcode = 'P0001';
  end if;

  if p_starts_at is not null and p_ends_at is not null and p_ends_at <= p_starts_at then
    raise exception 'dates_invalid' using errcode = 'P0001';
  end if;
  if p_max_redemptions is not null and p_max_redemptions < 1 then
    raise exception 'limit_invalid' using errcode = 'P0001';
  end if;
  if p_per_user_limit is not null and p_per_user_limit < 1 then
    raise exception 'limit_invalid' using errcode = 'P0001';
  end if;

  -- Codes are unique per organisation (uq_price_rules_org_code), compared
  -- without case at checkout.
  if exists (
    select 1 from public.price_rules r
    where r.org_id = p_org_id
      and lower(r.code) = lower(v_code)
      and (p_rule_id is null or r.id <> p_rule_id)
  ) then
    raise exception 'code_taken' using errcode = 'P0001';
  end if;

  if p_rule_id is null then
    insert into public.price_rules (
      org_id, event_id, ticket_type_id, code, type, value_numeric, applies_to,
      starts_at, ends_at, max_redemptions, per_user_limit, is_active
    )
    values (
      p_org_id, p_event_id, null, v_code, v_type, v_value, 'order',
      p_starts_at, p_ends_at, p_max_redemptions, p_per_user_limit, true
    )
    returning id into v_id;
  else
    update public.price_rules r set
      code = v_code,
      type = v_type,
      value_numeric = v_value,
      starts_at = p_starts_at,
      ends_at = p_ends_at,
      max_redemptions = p_max_redemptions,
      per_user_limit = p_per_user_limit
    where r.id = p_rule_id
      and r.org_id = p_org_id
      and r.event_id = p_event_id
      and r.type in ('percent_discount', 'absolute_discount')
    returning r.id into v_id;
    if v_id is null then
      raise exception 'promo_not_found' using errcode = 'P0001';
    end if;
  end if;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    p_org_id, v_actor, 'price_rules', v_id::text,
    case when p_rule_id is null then 'insert'::public.audit_action else 'update'::public.audit_action end,
    jsonb_build_object(
      'business_action', case when p_rule_id is null then 'promo_code_created' else 'promo_code_updated' end,
      'event_id', p_event_id,
      'code', v_code,
      'discount_type', p_discount_type,
      'value', v_value
    )
  );

  return v_id;
end;
$$;

create or replace function public.fn_org_set_promo_code_active(
  p_org_id uuid,
  p_rule_id uuid,
  p_active boolean
)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_event uuid;
begin
  if v_actor is null or not app.is_org_manager(p_org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  update public.price_rules r
     set is_active = coalesce(p_active, false)
   where r.id = p_rule_id
     and r.org_id = p_org_id
     and r.code is not null
     and r.type in ('percent_discount', 'absolute_discount')
  returning r.event_id into v_event;
  if not found then
    raise exception 'promo_not_found' using errcode = 'P0001';
  end if;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (
    p_org_id, v_actor, 'price_rules', p_rule_id::text, 'update'::public.audit_action,
    jsonb_build_object(
      'business_action', case when coalesce(p_active, false) then 'promo_code_switched_on' else 'promo_code_switched_off' end,
      'event_id', v_event
    )
  );
end;
$$;

revoke all on function public.fn_org_save_promo_code(uuid, uuid, uuid, text, text, numeric, timestamptz, timestamptz, integer, integer) from public, anon;
revoke all on function public.fn_org_set_promo_code_active(uuid, uuid, boolean) from public, anon;
grant execute on function public.fn_org_save_promo_code(uuid, uuid, uuid, text, text, numeric, timestamptz, timestamptz, integer, integer) to authenticated, service_role;
grant execute on function public.fn_org_set_promo_code_active(uuid, uuid, boolean) to authenticated, service_role;
