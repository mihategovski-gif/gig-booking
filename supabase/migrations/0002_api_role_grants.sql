-- Table privileges for Supabase's API roles.
--
-- Newer Supabase projects no longer grant select/insert/update/delete on new
-- public tables to the API roles. The server reaches the database through the
-- Supabase secret key, which acts as `service_role`, so it needs these rights.
-- `anon` and `authenticated` (the publishable key) get nothing: all data access
-- goes through server code (plan section 14). Row level security stays on.
--
-- Names are unqualified, like 0001, so tests can run it in a throwaway schema.
-- The role checks keep this file runnable on a plain PostgreSQL test database,
-- where these Supabase roles do not exist.

do $$
declare
  tables text := 'settings, bookable_hours, acts, bookings, booking_acts, '
              || 'reviews, blocked_periods, enquiries, gallery_items';
  views  text := 'published_reviews, review_stats';
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute format('grant usage on schema %I to service_role', current_schema());
    execute 'grant select, insert, update, delete on table ' || tables || ' to service_role';
    execute 'grant select on table ' || views || ' to service_role';
    -- Tables added by later migrations (run as the same role) get the same rights.
    execute format('alter default privileges in schema %I grant select, insert, update, delete on tables to service_role', current_schema());
  end if;

  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table ' || tables || ', ' || views || ' from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table ' || tables || ', ' || views || ' from authenticated';
  end if;
end
$$;
