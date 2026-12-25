-- Let people change their username (handle) from account settings.
--
-- Handles already exist (user_handles, created at sign-up as name_1a2b3c4d)
-- but could only be picked once, during onboarding, by a direct insert. This
-- RPC changes them with the same rules as the table (format check, reserved
-- names via tr_user_handles_check_reserved, unique) and a cooling-off period:
-- a chosen handle can change once every 7 days, so a released handle can't be
-- bounced between accounts. The auto-generated sign-up handle can always be
-- replaced. Guests (anonymous users) can't take handles.

create or replace function public.fn_set_my_handle(p_handle text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_handle text := lower(btrim(coalesce(p_handle, '')));
  v_current text;
  v_changed_at timestamptz;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from auth.users u where u.id = v_user and u.is_anonymous is true) then
    raise exception 'account_required' using errcode = 'P0001';
  end if;
  if v_handle !~ '^[a-z0-9][a-z0-9_]{2,29}$' then
    raise exception 'handle_invalid' using errcode = 'P0001';
  end if;

  select h.handle, h.updated_at into v_current, v_changed_at
  from public.user_handles h where h.user_id = v_user for update;
  if v_current = v_handle then
    return v_handle;
  end if;
  -- Sign-up handles end in "_" and the first 8 hex digits of the user id.
  if v_current is not null
      and v_current !~ ('_' || left(replace(v_user::text, '-', ''), 8) || '$')
      and v_changed_at > now() - interval '7 days' then
    raise exception 'handle_change_too_soon' using errcode = 'P0001';
  end if;

  begin
    insert into public.user_handles (user_id, handle)
    values (v_user, v_handle)
    on conflict (user_id) do update set handle = excluded.handle;
  exception
    when unique_violation then
      raise exception 'handle_taken' using errcode = 'P0001';
    when check_violation then
      raise exception 'handle_reserved' using errcode = 'P0001';
  end;
  return v_handle;
end;
$$;

revoke all on function public.fn_set_my_handle(text) from public, anon;
grant execute on function public.fn_set_my_handle(text) to authenticated;
