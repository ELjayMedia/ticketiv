-- TICK-563 — artists list tour dates sold elsewhere.
--
-- An artist (owner or manager in artist_members) can list a show that is not a
-- Ticketiv event, for example a date in South Africa sold on another ticketing
-- site, with a link to where the tickets are sold. It shows on the artist's
-- tour dates with a "Tickets elsewhere" tag.
--
-- No money: these rows never create an order, fee, payout or ledger entry,
-- and the link always opens outside Ticketiv. Links must be https and may not
-- point at a Ticketiv host (a show sold on Ticketiv is a real event instead).
--
-- Additive: one new table, RLS, and SECURITY DEFINER write RPCs. Nothing
-- existing changes.

create table if not exists public.artist_external_dates (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references public.artists (id) on delete cascade,
  title text,
  starts_at timestamptz not null,
  tz text not null default 'Africa/Mbabane',
  venue_name text not null,
  city text not null,
  country text,
  ticket_url text not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint artist_external_dates_check check (
    (title is null or length(title) between 1 and 120)
    and length(venue_name) between 1 and 120
    and length(city) between 1 and 80
    and (country is null or length(country) between 1 and 80)
    and length(tz) between 1 and 64
    and length(ticket_url) <= 500
    and ticket_url ~* '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:[0-9]+)?([/?#][^[:space:]]*)?$'
    and ticket_url !~* '^https://([a-z0-9-]+\.)*ticketiv\.(app|com|test)([:/?#]|$)'
  )
);

create index if not exists artist_external_dates_artist_idx on public.artist_external_dates (artist_id, starts_at);

-- ── RLS ────────────────────────────────────────────────────────────────────
alter table public.artist_external_dates enable row level security;
revoke all on public.artist_external_dates from anon, authenticated;
grant select on public.artist_external_dates to anon, authenticated;
grant all on public.artist_external_dates to service_role;

-- Public: upcoming dates only. The artist chose to publish them; nothing else
-- about the artist is exposed through this table.
drop policy if exists artist_external_dates_public_select on public.artist_external_dates;
create policy artist_external_dates_public_select on public.artist_external_dates
  for select to anon, authenticated
  using (starts_at >= now() - interval '12 hours');

-- Owners, managers and platform admins also see past ones in the workspace.
drop policy if exists artist_external_dates_member_select on public.artist_external_dates;
create policy artist_external_dates_member_select on public.artist_external_dates
  for select to authenticated
  using (app.is_artist_member(artist_id) or app.is_platform_admin());

-- ── RPCs ───────────────────────────────────────────────────────────────────
-- Add (p_id null) or edit (p_id set) one date. Re-checks membership; the table
-- check constraint is the final word on the link rules.
create or replace function public.fn_save_artist_external_date(
  p_artist_id uuid,
  p_id uuid,
  p_title text,
  p_starts_at timestamptz,
  p_tz text,
  p_venue_name text,
  p_city text,
  p_country text,
  p_ticket_url text
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_id uuid;
  v_url text := btrim(coalesce(p_ticket_url, ''));
begin
  if app.artist_role(p_artist_id) is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_starts_at is null then
    raise exception 'date_invalid' using errcode = 'P0001';
  end if;
  if p_id is null and p_starts_at < now() then
    raise exception 'date_in_past' using errcode = 'P0001';
  end if;
  if nullif(btrim(coalesce(p_venue_name, '')), '') is null or nullif(btrim(coalesce(p_city, '')), '') is null then
    raise exception 'place_required' using errcode = 'P0001';
  end if;
  if v_url !~* '^https://' then
    raise exception 'ticket_link_invalid' using errcode = 'P0001';
  end if;
  if v_url ~* '^https://([a-z0-9-]+\.)*ticketiv\.(app|com|test)([:/?#]|$)' then
    raise exception 'ticket_link_ticketiv' using errcode = 'P0001';
  end if;
  if (select count(*) from public.artist_external_dates d where d.artist_id = p_artist_id and d.starts_at >= now()) >= 100
     and p_id is null then
    raise exception 'too_many_dates' using errcode = 'P0001';
  end if;

  if p_id is null then
    insert into public.artist_external_dates (artist_id, title, starts_at, tz, venue_name, city, country, ticket_url, created_by)
    values (
      p_artist_id,
      nullif(btrim(coalesce(p_title, '')), ''),
      p_starts_at,
      coalesce(nullif(btrim(coalesce(p_tz, '')), ''), 'Africa/Mbabane'),
      btrim(p_venue_name),
      btrim(p_city),
      nullif(btrim(coalesce(p_country, '')), ''),
      v_url,
      (select auth.uid())
    )
    returning id into v_id;
    perform app.audit_artist('artist_external_dates', v_id::text, 'artist_external_date_added', jsonb_build_object('artist_id', p_artist_id));
  else
    update public.artist_external_dates set
      title = nullif(btrim(coalesce(p_title, '')), ''),
      starts_at = p_starts_at,
      tz = coalesce(nullif(btrim(coalesce(p_tz, '')), ''), 'Africa/Mbabane'),
      venue_name = btrim(p_venue_name),
      city = btrim(p_city),
      country = nullif(btrim(coalesce(p_country, '')), ''),
      ticket_url = v_url,
      updated_at = now()
    where id = p_id and artist_id = p_artist_id
    returning id into v_id;
    if v_id is null then
      raise exception 'date_not_found' using errcode = 'P0001';
    end if;
    perform app.audit_artist('artist_external_dates', v_id::text, 'artist_external_date_updated', jsonb_build_object('artist_id', p_artist_id));
  end if;
  return v_id;
end;
$$;

create or replace function public.fn_delete_artist_external_date(p_artist_id uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if app.artist_role(p_artist_id) is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from public.artist_external_dates where id = p_id and artist_id = p_artist_id;
  if not found then
    raise exception 'date_not_found' using errcode = 'P0001';
  end if;
  perform app.audit_artist('artist_external_dates', p_id::text, 'artist_external_date_removed', jsonb_build_object('artist_id', p_artist_id));
end;
$$;

revoke all on function public.fn_save_artist_external_date(uuid, uuid, text, timestamptz, text, text, text, text, text) from public, anon;
revoke all on function public.fn_delete_artist_external_date(uuid, uuid) from public, anon;
grant execute on function public.fn_save_artist_external_date(uuid, uuid, text, timestamptz, text, text, text, text, text) to authenticated, service_role;
grant execute on function public.fn_delete_artist_external_date(uuid, uuid) to authenticated, service_role;
