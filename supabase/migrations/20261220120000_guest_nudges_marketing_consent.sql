-- Guest checkout follow-up, marketing consent and opt-outs.
--
-- 1. notifications: allow the 'ticket_issued' type and the 'whatsapp'
--    channel. Ticket delivery (lib/notifications/transactional.ts) has logged
--    with both since TICK-77, and every insert has been rejected by this
--    constraint, so delivery was never recorded and the dedupe / "already
--    sent" checks never matched. Also adds 'guest_signup_followup'.
-- 2. marketing_consents: the unticked "Send me news about events" box at
--    checkout. One row per order, from the order's own contacts.
-- 3. contact_suppressions: contacts that asked us to stop (guest follow-up
--    or marketing). Checked before every follow-up and excluded from exports.
-- 4. guest_signup_followups: at most one "your tickets are waiting, create an
--    account" message per guest contact, after their event.
--
-- All tables are service-role only (RLS on, no policies) except that buyers
-- can read their own consent rows.

-- 1 ─────────────────────────────────────────────────────────────────────
alter table public.notifications drop constraint if exists check_notifications_type_channel;
alter table public.notifications add constraint check_notifications_type_channel check (
  type = any (array[
    'email_confirmation', 'ticket_delivery', 'transfer_notification', 'refund_alert', 'generic',
    'ticket_purchase_succeeded', 'payment_succeeded', 'payment_failed', 'event_published',
    'event_changed', 'event_invite', 'refund_updated', 'payout_updated', 'ticket_transfer_updated',
    'tapband_credential_lost', 'ticket_transfer', 'ticket_transfer_accepted', 'ticket_transfer_declined',
    'organizer_new_event', 'artist_new_event', 'event_update', 'event_reminder', 'saved_event_reminder',
    'feedback_request', 'duplicate_permission_request', 'duplicate_permission_decision',
    'email_broadcast', 'refund_request', 'resale_listing_created', 'resale_purchase_completed',
    'waitlist_offer_fulfilled', 'venue_claim_decision', 'venue_new_event', 'artist_claim_decision',
    'resale_listing_sold', 'series_new_event', 'venue_enquiry', 'venue_enquiry_message',
    'venue_enquiry_decision', 'artist_booking_request', 'artist_booking_message',
    'artist_booking_decision', 'artist_announcement',
    'ticket_issued', 'guest_signup_followup'
  ])
  and (channel is null or channel = any (array['email', 'sms', 'whatsapp', 'push', 'in_app']))
);

-- A contact as one comparable key: e:<email> or p:<digits>.
create or replace function public.fn_contact_key(p_email text, p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    'e:' || nullif(public.fn_normalize_email(nullif(trim(p_email), '')), ''),
    'p:' || nullif(public.fn_normalize_phone(nullif(trim(p_phone), '')), '')
  );
$$;

-- 2 ─────────────────────────────────────────────────────────────────────
create table if not exists public.marketing_consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  order_id uuid unique references public.orders(id) on delete set null,
  email text,
  phone text,
  source text not null check (source in ('checkout', 'free_claim')),
  consent_text text not null check (char_length(consent_text) between 10 and 500),
  consented_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  check (email is not null or phone is not null)
);
create index if not exists marketing_consents_user_idx on public.marketing_consents (user_id);
alter table public.marketing_consents enable row level security;
revoke all on table public.marketing_consents from public, anon, authenticated;
grant select on table public.marketing_consents to authenticated;
grant all on table public.marketing_consents to service_role;
drop policy if exists marketing_consents_select_own on public.marketing_consents;
create policy marketing_consents_select_own on public.marketing_consents
  for select to authenticated using (user_id = (select auth.uid()));

-- 3 ─────────────────────────────────────────────────────────────────────
create table if not exists public.contact_suppressions (
  contact_key text primary key,
  reason text not null check (reason in ('guest_followup_opt_out', 'marketing_opt_out')),
  created_at timestamptz not null default now()
);
alter table public.contact_suppressions enable row level security;
revoke all on table public.contact_suppressions from public, anon, authenticated;
grant all on table public.contact_suppressions to service_role;

-- 4 ─────────────────────────────────────────────────────────────────────
create table if not exists public.guest_signup_followups (
  contact_key text primary key,
  order_id uuid references public.orders(id) on delete set null,
  status text not null check (status in ('claimed', 'sent', 'skipped', 'failed')),
  channel text check (channel in ('email', 'sms')),
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text
);
alter table public.guest_signup_followups enable row level security;
revoke all on table public.guest_signup_followups from public, anon, authenticated;
grant all on table public.guest_signup_followups to service_role;

-- Buyer ticks the box: record consent for their own order (guest sessions
-- included). Contacts come from the order, never from the caller.
create or replace function public.fn_record_marketing_consent(p_order_id uuid, p_source text, p_consent_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_order public.orders%rowtype;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_source not in ('checkout', 'free_claim') then raise exception 'invalid_source' using errcode = 'P0001'; end if;
  select * into v_order from public.orders o where o.id = p_order_id and o.buyer_id = v_user;
  if not found then raise exception 'order_not_found' using errcode = 'P0002'; end if;
  insert into public.marketing_consents (user_id, order_id, email, phone, source, consent_text)
  values (
    v_user, v_order.id,
    nullif(trim(coalesce(v_order.buyer_email, v_order.email)), ''),
    nullif(trim(coalesce(v_order.buyer_phone, v_order.phone)), ''),
    p_source, p_consent_text
  )
  on conflict (order_id) do nothing;
end;
$$;
revoke all on function public.fn_record_marketing_consent(uuid, text, text) from public, anon;
grant execute on function public.fn_record_marketing_consent(uuid, text, text) to authenticated;

-- Opt-out from a signed link: suppress the contact and withdraw any consent.
create or replace function public.fn_suppress_contact(p_contact_key text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contact_key !~ '^(e|p):.+' then raise exception 'invalid_contact' using errcode = 'P0001'; end if;
  insert into public.contact_suppressions (contact_key, reason) values (p_contact_key, p_reason)
  on conflict (contact_key) do nothing;
  update public.marketing_consents c set withdrawn_at = now()
  where c.withdrawn_at is null
    and (public.fn_contact_key(c.email, null) = p_contact_key or public.fn_contact_key(null, c.phone) = p_contact_key);
end;
$$;
revoke all on function public.fn_suppress_contact(text, text) from public, anon, authenticated;
grant execute on function public.fn_suppress_contact(text, text) to service_role;

-- Claim up to p_limit guests whose event ended 12h–14 days ago, who still
-- have no account for that email/phone, haven't been followed up and haven't
-- opted out. Claiming inserts the follow-up row, so each guest is messaged
-- at most once even with overlapping runs.
create or replace function public.fn_claim_guest_signup_followups(p_limit integer default 50)
returns table (contact_key text, order_id uuid, email text, phone text, event_title text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with guest_orders as (
    select o.id, o.created_at,
           nullif(trim(coalesce(o.buyer_email, o.email)), '') as email,
           nullif(trim(coalesce(o.buyer_phone, o.phone)), '') as phone,
           ev.title, ev.ended_at
    from public.orders o
    join auth.users bu on bu.id = o.buyer_id and bu.is_anonymous is true
    cross join lateral (
      select max(e.title) as title, max(coalesce(e.ends_at, e.starts_at + interval '6 hours')) as ended_at
      from public.order_items oi
      join public.ticket_types tt on tt.id = oi.ticket_type_id
      join public.events e on e.id = tt.event_id
      where oi.order_id = o.id
    ) ev
    where o.status = 'paid'
      and ev.ended_at between now() - interval '14 days' and now() - interval '12 hours'
  ),
  candidates as (
    select distinct on (public.fn_contact_key(g.email, g.phone))
      public.fn_contact_key(g.email, g.phone) as key, g.id, g.email, g.phone, g.title
    from guest_orders g
    where public.fn_contact_key(g.email, g.phone) is not null
      and not exists (
        select 1 from public.guest_signup_followups f
        where f.contact_key in (public.fn_contact_key(g.email, null), public.fn_contact_key(null, g.phone))
      )
      and not exists (
        select 1 from public.contact_suppressions s
        where s.contact_key in (public.fn_contact_key(g.email, null), public.fn_contact_key(null, g.phone))
      )
      and not exists (
        select 1 from auth.users u
        where u.is_anonymous is not true and (
          (g.email is not null and u.email_confirmed_at is not null
            and public.fn_normalize_email(u.email) = public.fn_normalize_email(g.email))
          or (g.phone is not null and u.phone_confirmed_at is not null
            and public.fn_normalize_phone(u.phone) = public.fn_normalize_phone(g.phone))
        )
      )
    order by public.fn_contact_key(g.email, g.phone), g.created_at desc
    limit greatest(1, least(coalesce(p_limit, 50), 200))
  ),
  claimed as (
    insert into public.guest_signup_followups (contact_key, order_id, status)
    select c.key, c.id, 'claimed' from candidates c
    on conflict on constraint guest_signup_followups_pkey do nothing
    returning guest_signup_followups.contact_key
  )
  select c.key, c.id, c.email, c.phone, c.title
  from candidates c join claimed k on k.contact_key = c.key;
end;
$$;
revoke all on function public.fn_claim_guest_signup_followups(integer) from public, anon, authenticated;
grant execute on function public.fn_claim_guest_signup_followups(integer) to service_role;

-- 'released' drops the claim (the channel wasn't available), so the guest
-- can be followed up once it is.
create or replace function public.fn_mark_guest_signup_followup(
  p_contact_key text, p_status text, p_channel text default null, p_error text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status = 'released' then
    delete from public.guest_signup_followups where contact_key = p_contact_key and status = 'claimed';
    return;
  end if;
  update public.guest_signup_followups
  set status = p_status, channel = p_channel, last_error = left(p_error, 500),
      sent_at = case when p_status = 'sent' then now() else sent_at end
  where contact_key = p_contact_key;
end;
$$;
revoke all on function public.fn_mark_guest_signup_followup(text, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_mark_guest_signup_followup(text, text, text, text) to service_role;

-- Super-admin export: guests (no account yet) who ticked the marketing box
-- and haven't withdrawn or opted out. Latest consent per contact.
create or replace function public.fn_admin_marketing_guest_contacts()
returns table (email text, phone text, consented_at timestamptz, source text, consent_text text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (public.fn_contact_key(c.email, c.phone))
    c.email, c.phone, c.consented_at, c.source, c.consent_text
  from public.marketing_consents c
  left join auth.users u on u.id = c.user_id
  where c.withdrawn_at is null
    and (u.id is null or u.is_anonymous is true)
    and not exists (
      select 1 from public.contact_suppressions s
      where s.contact_key in (public.fn_contact_key(c.email, null), public.fn_contact_key(null, c.phone))
    )
  order by public.fn_contact_key(c.email, c.phone), c.consented_at desc;
$$;
revoke all on function public.fn_admin_marketing_guest_contacts() from public, anon, authenticated;
grant execute on function public.fn_admin_marketing_guest_contacts() to service_role;
