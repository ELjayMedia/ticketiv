-- Merge two Ticketiv accounts that belong to one person (for example one made
-- with a cellphone number and one with an email address), after an admin has
-- checked an identity document.
--
-- Flow:
--   1. Signed in to account A, the person proves they own account B by
--      entering B's email/phone and password (checked by the app, never
--      stored), and uploads a photo of an ID document and a selfie into a
--      private bucket under their own folder.
--   2. The app (service role) creates the request: fn_create_account_merge_request.
--   3. A super_admin or support_admin compares the document with both
--      accounts and approves or rejects (fn_admin_decide_account_merge).
--      Approval moves B's data into A (fn_merge_user_accounts); the app then
--      releases B's sign-in identifiers and gives A the one it lacked.
--   4. Documents are deleted 30 days after the decision.

-- Private bucket: owners may upload into their own folder only, and can't
-- read back; admins see documents through short-lived signed URLs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('identity-documents', 'identity-documents', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists identity_documents_insert_own on storage.objects;
create policy identity_documents_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'identity-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false)
  );

create table if not exists public.account_merge_requests (
  id uuid primary key default gen_random_uuid(),
  -- The account that stays (the one the person was signed in to).
  requester_id uuid not null references auth.users(id) on delete cascade,
  -- The account whose data moves and which is then closed.
  source_user_id uuid not null references auth.users(id) on delete cascade,
  source_identifier_masked text not null,
  document_type text not null check (document_type in ('national_id', 'passport', 'drivers_licence')),
  id_document_path text not null,
  selfie_path text not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'merged', 'rejected', 'cancelled')),
  submitted_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  decision_note text check (decision_note is null or char_length(decision_note) <= 2000),
  merged_at timestamptz,
  merge_summary jsonb,
  documents_deleted_at timestamptz,
  -- Sign-in identifiers moving to the requester, recorded before the source
  -- account is closed so a retried finish never loses them.
  moved_email text,
  moved_phone text,
  check (requester_id <> source_user_id)
);
create unique index if not exists account_merge_requests_one_open_per_requester
  on public.account_merge_requests (requester_id) where status in ('pending', 'approved');
create unique index if not exists account_merge_requests_one_open_per_source
  on public.account_merge_requests (source_user_id) where status in ('pending', 'approved');

alter table public.account_merge_requests enable row level security;
revoke all on table public.account_merge_requests from public, anon, authenticated;
grant select on table public.account_merge_requests to authenticated;
grant all on table public.account_merge_requests to service_role;
drop policy if exists account_merge_requests_select_own on public.account_merge_requests;
create policy account_merge_requests_select_own on public.account_merge_requests
  for select to authenticated using (requester_id = (select auth.uid()));

-- Called by the app after it has verified the source account's password and
-- the uploads. Service role only: the caller vouches for p_source_user_id.
create or replace function public.fn_create_account_merge_request(
  p_requester_id uuid, p_source_user_id uuid, p_source_identifier_masked text,
  p_document_type text, p_id_document_path text, p_selfie_path text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_requester_id = p_source_user_id then
    raise exception 'same_account' using errcode = 'P0001';
  end if;
  if exists (select 1 from auth.users u where u.id in (p_requester_id, p_source_user_id)
             and (u.is_anonymous is true or u.deleted_at is not null)) then
    raise exception 'account_not_eligible' using errcode = 'P0001';
  end if;
  -- Admin accounts are merged by hand, never through this flow.
  if exists (select 1 from public.admin_users a where a.user_id in (p_requester_id, p_source_user_id) and a.active) then
    raise exception 'admin_account' using errcode = 'P0001';
  end if;
  if split_part(p_id_document_path, '/', 1) <> p_requester_id::text
      or split_part(p_selfie_path, '/', 1) <> p_requester_id::text then
    raise exception 'document_path_invalid' using errcode = 'P0001';
  end if;

  insert into public.account_merge_requests (
    requester_id, source_user_id, source_identifier_masked, document_type, id_document_path, selfie_path
  ) values (
    p_requester_id, p_source_user_id, left(p_source_identifier_masked, 120), p_document_type,
    p_id_document_path, p_selfie_path
  ) returning id into v_id;
  return v_id;
exception
  when unique_violation then
    raise exception 'merge_request_open' using errcode = 'P0001';
end;
$$;
revoke all on function public.fn_create_account_merge_request(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_create_account_merge_request(uuid, uuid, text, text, text, text) to service_role;

create or replace function public.fn_cancel_my_account_merge_request(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.account_merge_requests
  set status = 'cancelled', decided_at = now()
  where id = p_request_id and requester_id = (select auth.uid()) and status = 'pending';
  if not found then raise exception 'merge_request_not_found' using errcode = 'P0002'; end if;
end;
$$;
revoke all on function public.fn_cancel_my_account_merge_request(uuid) from public, anon;
grant execute on function public.fn_cancel_my_account_merge_request(uuid) to authenticated;

-- Move everything that references the source user to the requester.
--
-- Walks every foreign key in the public schema that points at auth.users and
-- rewrites it row by row, so tables added later are covered too. A row that
-- would collide with one the requester already has (a follow, a favourite,
-- their own profile) is deleted from the source instead. Left alone:
-- who-did-what history (columns ending in _by, actor/operator/cashier
-- columns, the audit log) and admin access.
create or replace function public.fn_merge_user_accounts(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_req public.account_merge_requests%rowtype;
  v_from uuid;
  v_to uuid;
  v_fk record;
  v_row record;
  v_moved integer;
  v_dropped integer;
  v_kept integer;
  v_summary jsonb := '{}'::jsonb;
begin
  select * into v_req from public.account_merge_requests where id = p_request_id for update;
  if not found then raise exception 'merge_request_not_found' using errcode = 'P0002'; end if;
  if v_req.status <> 'approved' then raise exception 'merge_request_not_approved' using errcode = 'P0001'; end if;
  if v_req.merged_at is not null then return v_req.merge_summary; end if;
  v_from := v_req.source_user_id;
  v_to := v_req.requester_id;

  -- Keep details the requester is missing before the source's copies go.
  update public.user_private_profiles t set
    name = coalesce(t.name, s.name), surname = coalesce(t.surname, s.surname), phone = coalesce(t.phone, s.phone)
  from public.user_private_profiles s where t.user_id = v_to and s.user_id = v_from;
  update public.profiles t set
    display_name = coalesce(t.display_name, s.display_name), avatar_url = coalesce(t.avatar_url, s.avatar_url)
  from public.profiles s where t.user_id = v_to and s.user_id = v_from;

  for v_fk in
    select c.conrelid::regclass as tbl, a.attname as col
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'auth.users'::regclass
      and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1
      and c.conrelid not in ('public.audit_log'::regclass, 'public.admin_users'::regclass,
                             'public.admin_queue_claims'::regclass, 'public.account_merge_requests'::regclass)
      and a.attname !~ '_by$'
      and a.attname not in ('actor_id', 'operator_user_id', 'cashier_user_id')
    order by 1, 2
  loop
    v_moved := 0; v_dropped := 0; v_kept := 0;
    for v_row in execute format('select ctid from %s where %I = $1', v_fk.tbl, v_fk.col) using v_from loop
      begin
        execute format('update %s set %I = $1 where ctid = $2', v_fk.tbl, v_fk.col) using v_to, v_row.ctid;
        v_moved := v_moved + 1;
      exception when unique_violation or exclusion_violation or check_violation then
        begin
          execute format('delete from %s where ctid = $1', v_fk.tbl) using v_row.ctid;
          v_dropped := v_dropped + 1;
        exception when others then
          v_kept := v_kept + 1;
        end;
      end;
    end loop;
    if v_moved + v_dropped + v_kept > 0 then
      v_summary := v_summary || jsonb_build_object(
        v_fk.tbl::text || '.' || v_fk.col, jsonb_build_object('moved', v_moved, 'duplicates_removed', v_dropped, 'left', v_kept)
      );
    end if;
  end loop;

  update public.account_merge_requests set merged_at = now(), merge_summary = v_summary where id = p_request_id;
  return v_summary;
end;
$$;
revoke all on function public.fn_merge_user_accounts(uuid) from public, anon, authenticated;
grant execute on function public.fn_merge_user_accounts(uuid) to service_role;

-- Admin decision. Approving merges the data in the same transaction; the app
-- then finishes the sign-in side and marks the request 'merged'.
create or replace function public.fn_admin_decide_account_merge(
  p_request_id uuid, p_admin_id uuid, p_approve boolean, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_summary jsonb;
begin
  if not exists (select 1 from public.admin_users a where a.user_id = p_admin_id and a.active
                 and a.role_tier in ('super_admin', 'support_admin')) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not p_approve and char_length(coalesce(trim(p_note), '')) < 5 then
    raise exception 'note_required' using errcode = 'P0001';
  end if;
  update public.account_merge_requests
  set status = case when p_approve then 'approved' else 'rejected' end,
      decided_at = now(), decided_by = p_admin_id, decision_note = nullif(trim(p_note), '')
  where id = p_request_id and status = 'pending';
  if not found then raise exception 'merge_request_not_pending' using errcode = 'P0001'; end if;

  if p_approve then
    v_summary := public.fn_merge_user_accounts(p_request_id);
  end if;

  insert into public.audit_log (org_id, actor_id, table_name, record_id, action, changes)
  values (null, p_admin_id, 'account_merge_requests', p_request_id, 'update',
          jsonb_build_object('business_action', case when p_approve then 'account_merge_approved' else 'account_merge_rejected' end,
                             'summary', v_summary));
  return coalesce(v_summary, '{}'::jsonb);
end;
$$;
revoke all on function public.fn_admin_decide_account_merge(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.fn_admin_decide_account_merge(uuid, uuid, boolean, text) to service_role;

create or replace function public.fn_record_account_merge_identifiers(p_request_id uuid, p_email text, p_phone text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.account_merge_requests
  set moved_email = coalesce(moved_email, nullif(trim(p_email), '')),
      moved_phone = coalesce(moved_phone, nullif(trim(p_phone), ''))
  where id = p_request_id and status = 'approved';
$$;
revoke all on function public.fn_record_account_merge_identifiers(uuid, text, text) from public, anon, authenticated;
grant execute on function public.fn_record_account_merge_identifiers(uuid, text, text) to service_role;

create or replace function public.fn_mark_account_merge_finished(p_request_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.account_merge_requests set status = 'merged'
  where id = p_request_id and status = 'approved' and merged_at is not null;
$$;
revoke all on function public.fn_mark_account_merge_finished(uuid) from public, anon, authenticated;
grant execute on function public.fn_mark_account_merge_finished(uuid) to service_role;

-- Documents of decided requests (or cancelled ones) older than 30 days.
create or replace function public.fn_account_merge_documents_due(p_limit integer default 100)
returns table (id uuid, id_document_path text, selfie_path text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.id_document_path, r.selfie_path
  from public.account_merge_requests r
  where r.documents_deleted_at is null
    and r.status in ('merged', 'rejected', 'cancelled')
    and r.decided_at < now() - interval '30 days'
  order by r.decided_at
  limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;
revoke all on function public.fn_account_merge_documents_due(integer) from public, anon, authenticated;
grant execute on function public.fn_account_merge_documents_due(integer) to service_role;

create or replace function public.fn_mark_account_merge_documents_deleted(p_request_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.account_merge_requests set documents_deleted_at = now() where id = p_request_id;
$$;
revoke all on function public.fn_mark_account_merge_documents_deleted(uuid) from public, anon, authenticated;
grant execute on function public.fn_mark_account_merge_documents_deleted(uuid) to service_role;
