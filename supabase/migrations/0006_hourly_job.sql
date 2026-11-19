-- Milestone 7: the hourly job (plan section 12).
--
-- 1. settings.retention_months: how long declined, expired and cancelled
--    requests are kept after the gig (task 5, "[DEFAULT] 12 months"). Editable
--    in admin Settings like every other default. update_admin_settings is
--    replaced so it saves the new column; when the caller does not send it
--    (the previous version of the code, during a deploy) the value is kept.
-- 2. bookings.calendar_mismatch: what the job found wrong with the booking's
--    event on the Gigs calendar (task 3): the event was deleted in Google, its
--    time was changed there, or there is an event the booking should not have.
--    null = nothing wrong. Shown in admin; the job clears it once it is fixed.
-- 3. expire_lapsed_bookings: task 1. Takes the booking-insert lock of 0004, so
--    it takes turns with booking creation and Change time and cannot deadlock
--    with them.
-- 4. bookings_needing_calendar_sync: task 2, which bookings to write again.
-- 5. job_runs, start_job, finish_job: a lease, so two runs of the job (the
--    schedule and a manual run) never work at the same time, and the last
--    run's report.
--
-- Same conventions as 0003 and 0005: SECURITY INVOKER, unqualified names,
-- "set search_path from current", execute for service_role only.

-- ---------------------------------------------------------------------------
-- 1. Retention setting
-- ---------------------------------------------------------------------------

alter table settings
  add column retention_months integer not null default 12
  check (retention_months between 1 and 120);

create or replace function update_admin_settings(p_settings jsonb, p_hours jsonb, p_acts jsonb)
returns void
language plpgsql
set search_path from current
as $$
declare
  v_count integer;
begin
  update settings
     set timezone              = p_settings->>'timezone',
         slot_step_min         = (p_settings->>'slot_step_min')::integer,
         duration_step_min     = (p_settings->>'duration_step_min')::integer,
         min_hours             = (p_settings->>'min_hours')::numeric,
         max_hours             = (p_settings->>'max_hours')::numeric,
         min_notice_hours      = (p_settings->>'min_notice_hours')::integer,
         horizon_days          = (p_settings->>'horizon_days')::integer,
         pending_expiry_hours  = (p_settings->>'pending_expiry_hours')::integer,
         review_link_days      = (p_settings->>'review_link_days')::integer,
         retention_months      = coalesce((p_settings->>'retention_months')::integer, retention_months),
         blocking_calendar_ids = array(select jsonb_array_elements_text(p_settings->'blocking_calendar_ids')),
         gigs_calendar_id      = nullif(p_settings->>'gigs_calendar_id', ''),
         social_links          = p_settings->'social_links',
         service_area          = p_settings->>'service_area',
         updated_at            = now()
   where id;
  get diagnostics v_count = row_count;
  if v_count <> 1 then
    raise exception 'the settings row is missing';
  end if;

  update bookable_hours h
     set opens_at  = (x->>'opens_at')::time,
         closes_at = (x->>'closes_at')::time,
         is_closed = (x->>'is_closed')::boolean
    from jsonb_array_elements(p_hours) as x
   where h.weekday = (x->>'weekday')::smallint;
  get diagnostics v_count = row_count;
  if v_count <> 7 or jsonb_array_length(p_hours) <> 7 then
    raise exception 'bookable hours need exactly one row per weekday';
  end if;

  update acts a
     set name_mk        = x->>'name_mk',
         name_en        = x->>'name_en',
         description_mk = x->>'description_mk',
         description_en = x->>'description_en',
         setup_min      = (x->>'setup_min')::integer,
         teardown_min   = (x->>'teardown_min')::integer,
         is_active      = (x->>'is_active')::boolean,
         sort_order     = (x->>'sort_order')::smallint
    from jsonb_array_elements(p_acts) as x
   where a.id = x->>'id';
  get diagnostics v_count = row_count;
  if v_count <> jsonb_array_length(p_acts) then
    raise exception 'unknown act in settings';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Calendar mismatch
-- ---------------------------------------------------------------------------
-- {"kind": "missing" | "moved" | "extra", "detected_at": ...,
--  "event_start": ..., "event_end": ...}   (times only for "moved")

alter table bookings
  add column calendar_mismatch jsonb
  constraint bookings_calendar_mismatch_kind check (
    calendar_mismatch is null
    or (jsonb_typeof(calendar_mismatch) = 'object'
        and calendar_mismatch->>'kind' in ('missing', 'moved', 'extra'))
  );

-- ---------------------------------------------------------------------------
-- 3. expire_lapsed_bookings (task 1)
-- ---------------------------------------------------------------------------
-- Marks at most p_limit pending bookings whose hold has lapsed as expired and
-- returns their ids. Only rows this call changes are returned, so a booking is
-- never reported twice, and a second run finds nothing to do.

create function expire_lapsed_bookings(p_limit integer)
returns uuid[]
language plpgsql
set search_path from current
as $$
declare
  v_ids uuid[];
begin
  perform pg_advisory_xact_lock(727431002);

  with lapsed as (
    update bookings
       set status = 'expired'
     where id in (
       select id from bookings
        where status = 'pending' and expires_at <= now()
        order by expires_at
        limit p_limit
     )
    returning id
  )
  select coalesce(array_agg(id), '{}') into v_ids from lapsed;

  return v_ids;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. bookings_needing_calendar_sync (task 2)
-- ---------------------------------------------------------------------------
-- Bookings whose Gigs calendar event does not match their status:
--   a. a write failed earlier (calendar_sync_failed),
--   b. declined, expired or cancelled but still pointing at an event (the
--      server stopped before deleting it),
--   c. pending or accepted, not yet over, with no event, created more than
--      10 minutes ago (the server stopped before creating it).
-- Oldest first, at most p_limit.

create function bookings_needing_calendar_sync(p_now timestamptz, p_limit integer)
returns uuid[]
language sql
stable
set search_path from current
as $$
  select coalesce(array_agg(id), '{}')
    from (
      select id from bookings
       where calendar_sync_failed
          or (status in ('declined', 'expired', 'cancelled') and google_event_id is not null)
          or (status in ('pending', 'accepted') and google_event_id is null
              and ends_at > p_now and created_at < p_now - interval '10 minutes')
       order by created_at
       limit p_limit
    ) as due;
$$;

-- ---------------------------------------------------------------------------
-- 5. Job lease and last report
-- ---------------------------------------------------------------------------

create table job_runs (
  name             text primary key,
  run_id           uuid,
  locked_until     timestamptz,
  last_started_at  timestamptz,
  last_finished_at timestamptz,
  -- Counts and booking codes only, never names, emails or phone numbers.
  last_report      jsonb
);

alter table job_runs enable row level security;

-- Starts a run: returns a new run id, or null while another run's lease is
-- still valid. A run that crashed stops blocking when its lease ends.
create function start_job(p_name text, p_lease_seconds integer)
returns uuid
language plpgsql
set search_path from current
as $$
declare
  v_run uuid := gen_random_uuid();
  v_ok  boolean;
begin
  insert into job_runs (name) values (p_name) on conflict (name) do nothing;

  update job_runs
     set run_id = v_run,
         locked_until = now() + make_interval(secs => p_lease_seconds),
         last_started_at = now()
   where name = p_name
     and (locked_until is null or locked_until <= now())
  returning true into v_ok;

  return case when v_ok then v_run else null end;
end;
$$;

-- Ends a run and stores its report. Releases the lease only if it is still
-- this run's.
create function finish_job(p_name text, p_run_id uuid, p_report jsonb)
returns void
language sql
set search_path from current
as $$
  update job_runs
     set locked_until = case when run_id = p_run_id then null else locked_until end,
         last_finished_at = now(),
         last_report = p_report
   where name = p_name;
$$;

-- ---------------------------------------------------------------------------
-- Rights: the server's role only
-- ---------------------------------------------------------------------------

do $$
declare
  fns text[] := array[
    'update_admin_settings(jsonb, jsonb, jsonb)',
    'expire_lapsed_bookings(integer)',
    'bookings_needing_calendar_sync(timestamptz, integer)',
    'start_job(text, integer)',
    'finish_job(text, uuid, jsonb)'
  ];
  f text;
begin
  foreach f in array fns loop
    execute 'revoke all on function ' || f || ' from public';
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute 'revoke all on function ' || f || ' from anon';
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute 'revoke all on function ' || f || ' from authenticated';
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute 'grant execute on function ' || f || ' to service_role';
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert, update, delete on table job_runs to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table job_runs from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table job_runs from authenticated';
  end if;
end
$$;
