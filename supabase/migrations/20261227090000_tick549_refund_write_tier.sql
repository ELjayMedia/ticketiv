-- TICK-549 follow-up: read-only platform admins could still cancel a refund
-- or move it to processing. fn_transition_refund's organiser branch used
-- app.is_org_finance_viewer(), and that viewer check also accepts any active
-- platform admin through app.is_platform_admin(), read_only_admin included.
-- Viewing finance stays as it is. Only the write path now asks for an
-- organiser finance role on the order's org, or a mutating platform admin
-- (app.can_platform_mutate()), or the service role. Same signature, so
-- existing grants are kept. The rest of the body is unchanged from
-- 20261225050000_payout_refund_mutation_tier.sql.

create or replace function public.fn_transition_refund(
  p_refund_id uuid,
  p_new_status public.refund_status,
  p_provider_ref text default null,
  p_provider_payload jsonb default null
)
returns public.refunds
language plpgsql
security definer
set search_path = pg_catalog, app, public
as $function$
declare
  v_refund public.refunds;
  v_org uuid;
  v_is_service boolean := coalesce(auth.jwt() ->> 'role', '') = 'service_role';
begin
  if not v_is_service then
    perform app.require_claimed_account();
  end if;

  select r.* into v_refund
  from public.refunds r
  where r.id = p_refund_id
  for update;

  if not found then
    raise exception 'refund_not_found' using errcode = 'P0002';
  end if;

  select o.org_id into v_org
  from public.payments py
  join public.orders o on o.id = py.order_id
  where py.id = v_refund.payment_id;

  if p_new_status not in ('processing', 'processed', 'failed', 'cancelled') then
    raise exception 'invalid_refund_status' using errcode = '22023';
  end if;

  if p_new_status in ('processed', 'failed') then
    if not (v_is_service or app.can_platform_mutate()) then
      raise exception 'provider_or_platform_admin_required' using errcode = '42501';
    end if;
  elsif not (
    v_is_service
    or app.org_has_role(v_org, array['organizer_owner', 'organizer_admin', 'finance']::public.app_role[])
    or app.can_platform_mutate()
  ) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  update public.refunds
  set status = p_new_status,
      provider_ref = case
        when v_is_service or app.can_platform_mutate()
          then coalesce(p_provider_ref, provider_ref)
        else provider_ref
      end,
      provider_payload = case
        when v_is_service or app.can_platform_mutate()
          then coalesce(p_provider_payload, provider_payload)
        else provider_payload
      end,
      processed_at = case
        when p_new_status in ('processed', 'failed', 'cancelled') then now()
        else processed_at
      end
  where id = p_refund_id
  returning * into v_refund;

  return v_refund;
end;
$function$;
