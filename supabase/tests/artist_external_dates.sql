-- TICK-563 artist tour dates sold elsewhere: who can write, link rules, public reads.
-- Run against an ISOLATED database only; one transaction, rolled back.
\set ON_ERROR_STOP on
begin;

create temp table _results (n serial, label text, ok boolean, detail text) on commit drop;
grant all on _results to authenticated, anon;
grant usage, select on sequence _results_n_seq to authenticated, anon;

create function pg_temp.as_user(p_user uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user::text, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  execute 'set local role authenticated';
end $$;

create function pg_temp.expect(p_label text, p_sql text, p_should_succeed boolean, p_err text default '.') returns void
language plpgsql as $$
declare v_err text;
begin
  begin execute p_sql; exception when others then v_err := sqlerrm; end;
  if p_should_succeed then
    insert into _results (label, ok, detail) values (p_label, v_err is null, coalesce(v_err, 'ok'));
  else
    insert into _results (label, ok, detail) values (p_label, v_err is not null and v_err ~* p_err, coalesce(v_err, 'UNEXPECTEDLY SUCCEEDED'));
  end if;
end $$;

create function pg_temp.expect_eq(p_label text, p_sql text, p_expected text) returns void
language plpgsql as $$
declare v text;
begin
  execute p_sql into v;
  insert into _results (label, ok, detail) values (p_label, v is not distinct from p_expected, format('got %s, expected %s', v, p_expected));
end $$;

grant execute on function pg_temp.as_user(uuid), pg_temp.expect(text, text, boolean, text), pg_temp.expect_eq(text, text, text) to authenticated, anon;

create temp table _ids as select
  gen_random_uuid() as owner, gen_random_uuid() as manager, gen_random_uuid() as stranger, gen_random_uuid() as artist;
grant select on _ids to authenticated, anon;

insert into auth.users (id, email, aud, role, instance_id)
select x.id, x.email, 'authenticated', 'authenticated', '00000000-0000-0000-0000-000000000000'
from _ids i, lateral (values
  (i.owner, 'extdates-owner-' || left(i.owner::text, 8) || '@example.test'),
  (i.manager, 'extdates-manager-' || left(i.manager::text, 8) || '@example.test'),
  (i.stranger, 'extdates-stranger-' || left(i.stranger::text, 8) || '@example.test')
) as x(id, email);
-- primary_user_id makes the owner (synced into artist_members by trigger).
insert into public.artists (id, name, slug, primary_user_id)
select artist, 'Harness Tour Artist ' || left(artist::text, 6), 'harness-tour-' || left(artist::text, 8), owner from _ids;
insert into public.artist_members (artist_id, user_id, role) select artist, manager, 'artist_manager' from _ids;

-- ── owner and manager write ────────────────────────────────────────────────
select pg_temp.as_user(owner) from _ids;
select pg_temp.expect('owner: adds a date with an outside https link',
  format($q$select public.fn_save_artist_external_date(%L, null, 'Gospel Night', now() + interval '30 days', 'Africa/Johannesburg', 'Joburg Theatre', 'Johannesburg', 'South Africa', 'https://www.quicket.co.za/events/1/')$q$,
    (select artist from _ids)), true);
select pg_temp.expect('owner: http link refused',
  format($q$select public.fn_save_artist_external_date(%L, null, null, now() + interval '30 days', null, 'Venue', 'City', null, 'http://quicket.co.za/e/1')$q$,
    (select artist from _ids)), false, 'ticket_link_invalid');
select pg_temp.expect('owner: Ticketiv link refused',
  format($q$select public.fn_save_artist_external_date(%L, null, null, now() + interval '30 days', null, 'Venue', 'City', null, 'https://uat.ticketiv.app/events/x')$q$,
    (select artist from _ids)), false, 'ticket_link_ticketiv');
select pg_temp.expect('owner: past date refused for a new listing',
  format($q$select public.fn_save_artist_external_date(%L, null, null, now() - interval '2 days', null, 'Venue', 'City', null, 'https://webtickets.co.za/e/1')$q$,
    (select artist from _ids)), false, 'date_in_past');
select pg_temp.expect('owner: venue and city required',
  format($q$select public.fn_save_artist_external_date(%L, null, null, now() + interval '3 days', null, ' ', 'City', null, 'https://webtickets.co.za/e/1')$q$,
    (select artist from _ids)), false, 'place_required');
reset role;

select pg_temp.as_user(manager) from _ids;
select pg_temp.expect('manager: adds a date',
  format($q$select public.fn_save_artist_external_date(%L, null, null, now() + interval '40 days', 'Africa/Mbabane', 'Hall', 'Manzini', null, 'https://webtickets.co.za/e/2')$q$,
    (select artist from _ids)), true);
reset role;

-- ── strangers can't write; direct table writes are closed ──────────────────
select pg_temp.as_user(stranger) from _ids;
select pg_temp.expect('stranger: cannot add a date',
  format($q$select public.fn_save_artist_external_date(%L, null, null, now() + interval '30 days', null, 'Venue', 'City', null, 'https://quicket.co.za/e/9')$q$,
    (select artist from _ids)), false, 'forbidden');
select pg_temp.expect('stranger: cannot delete a date',
  format($q$select public.fn_delete_artist_external_date(%L, (select id from public.artist_external_dates where artist_id = %L limit 1))$q$,
    (select artist from _ids), (select artist from _ids)), false, 'forbidden');
select pg_temp.expect('stranger: direct insert blocked',
  format($q$insert into public.artist_external_dates (artist_id, starts_at, venue_name, city, ticket_url) values (%L, now() + interval '5 days', 'V', 'C', 'https://quicket.co.za/x')$q$,
    (select artist from _ids)), false, 'permission denied');
reset role;

-- ── the table refuses bad links even for the service role ──────────────────
select pg_temp.expect('table: Ticketiv host refused by the check',
  format($q$insert into public.artist_external_dates (artist_id, starts_at, venue_name, city, ticket_url) values (%L, now() + interval '5 days', 'V', 'C', 'https://ticketiv.app/events/x')$q$,
    (select artist from _ids)), false, 'artist_external_dates_check');
select pg_temp.expect('table: javascript link refused by the check',
  format($q$insert into public.artist_external_dates (artist_id, starts_at, venue_name, city, ticket_url) values (%L, now() + interval '5 days', 'V', 'C', 'javascript:alert(1)')$q$,
    (select artist from _ids)), false, 'artist_external_dates_check');
-- An old date, as if listed long ago.
insert into public.artist_external_dates (artist_id, starts_at, venue_name, city, ticket_url)
select artist, now() - interval '10 days', 'Old Hall', 'Mbabane', 'https://quicket.co.za/old' from _ids;

-- ── reads ──────────────────────────────────────────────────────────────────
set local role anon;
select pg_temp.expect_eq('public: sees upcoming dates only',
  format($q$select count(*)::text from public.artist_external_dates where artist_id = %L$q$, (select artist from _ids)), '2');
reset role;

select pg_temp.as_user(owner) from _ids;
select pg_temp.expect_eq('owner: sees past dates too',
  format($q$select count(*)::text from public.artist_external_dates where artist_id = %L$q$, (select artist from _ids)), '3');
select pg_temp.expect('owner: removes a date',
  format($q$select public.fn_delete_artist_external_date(%L, (select id from public.artist_external_dates where artist_id = %L and city = 'Manzini'))$q$,
    (select artist from _ids), (select artist from _ids)), true);
select pg_temp.expect_eq('owner: removal leaves two',
  format($q$select count(*)::text from public.artist_external_dates where artist_id = %L$q$, (select artist from _ids)), '2');
reset role;

do $$
declare v_fail int; v_total int; v_out text;
begin
  select count(*) filter (where not ok), count(*),
         string_agg(format('  %s  %-56s %s', case when ok then 'PASS' else 'FAIL' end, label, detail), E'\n' order by n)
  into v_fail, v_total, v_out from _results;
  raise notice E'ARTIST EXTERNAL DATES HARNESS\n%\n  passed=%  failed=%', v_out, v_total - v_fail, v_fail;
  if v_fail > 0 then raise exception 'artist external dates harness: % failure(s)', v_fail; end if;
end $$;

rollback;
