-- Add a display-only timestamp for the session tied to an issued ticket.
-- Preserve existing view columns, invoker security, grants, and owner scope.
create or replace view public.v_my_tickets
with (security_invoker = true)
as
select
  o.id as order_id,
  o.buyer_id,
  o.status as order_status,
  o.created_at as ordered_at,
  oi.id as order_item_id,
  oi.ticket_code,
  oi.checked_in_at,
  oi.revoked_at,
  tt.id as ticket_type_id,
  tt.name as ticket_type_name,
  tt.price_cents,
  tt.currency,
  e.id as event_id,
  e.title as event_title,
  e.slug as event_slug,
  e.city,
  e.cover_image_url,
  v.name as venue_name,
  v.address as venue_address,
  coalesce(nextd.starts_at, lastd.starts_at, e.starts_at) as event_starts_at,
  oi.status as order_item_status,
  oi.refunded_at,
  oi.transferred_from_order_item_id,
  oi.current_owner_id,
  coalesce(finald.ends_at, finald.starts_at, e.ends_at, e.starts_at) as event_ends_at,
  admission.starts_at as admission_starts_at
from public.order_items oi
join public.orders o on o.id = oi.order_id
join public.ticket_types tt on tt.id = oi.ticket_type_id
join public.events e on e.id = tt.event_id
left join public.venues v on v.id = e.venue_id
left join public.event_dates admission
  on admission.event_id = e.id and admission.id = tt.admission_date_id
left join lateral (
  -- Current or next occurrence: the first date whose end (or start, when no end
  -- is set) plus the 3-hour operational grace has not passed. While an
  -- occurrence of a multi-date event is in progress this is that occurrence,
  -- not the following one.
  select d.starts_at
  from public.event_dates d
  where d.event_id = e.id
    and coalesce(d.ends_at, d.starts_at) + interval '3 hours' >= now()
  order by d.starts_at
  limit 1
) nextd on true
left join lateral (
  select d.starts_at
  from public.event_dates d
  where d.event_id = e.id and d.starts_at < now()
  order by d.starts_at desc
  limit 1
) lastd on true
left join lateral (
  select d.starts_at, d.ends_at
  from public.event_dates d
  where d.event_id = e.id
  order by coalesce(d.ends_at, d.starts_at) desc
  limit 1
) finald on true
where oi.current_owner_id = (select auth.uid())
   or (oi.current_owner_id is null and o.buyer_id = (select auth.uid()));

comment on column public.v_my_tickets.admission_starts_at is
  'Display start of the ticket type''s fixed admission session; null for event-wide tickets.';
