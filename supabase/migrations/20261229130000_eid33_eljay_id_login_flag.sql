-- EID-33: platform flag for "Continue with ELJAY ID" on the login and sign-up pages.
-- Seeded OFF. While it is off, Ticketiv's own forms stay in place as the backup.
insert into public.feature_flags (key, enabled, description)
select 'eljay_id_login_enabled', false,
       'ELJAY ID sign-in replaces the Ticketiv login and sign-up forms (EID-33). Off keeps the old forms.'
where not exists (
  select 1 from public.feature_flags where key = 'eljay_id_login_enabled' and org_id is null
);
