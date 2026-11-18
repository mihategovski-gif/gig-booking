-- Milestone 6: admin area.
--
-- 1. calendar_status: one row remembering whether Google refused to read a
--    calendar (permission or not found, plan section 7.4 and edge case 11), for
--    the admin banner, and when the artist was last emailed about it, so the
--    email goes out at most once a day across all server instances.
-- 2. record_calendar_failure / record_calendar_ok: update that row.
-- 3. change_booking_time: Change time in admin (section 8.2, edge case 7) in
--    one transaction.
-- 4. update_admin_settings: the settings screen saves the settings row, the
--    seven bookable_hours rows and the acts in one transaction.
--
-- Same conventions as 0003: SECURITY INVOKER, unqualified names, "set
-- search_path from current", execute for service_role only. ADMIN_EMAIL is
-- never stored here (plan section 8.2, rule 1).

-- ---------------------------------------------------------------------------
-- 1. calendar_status
-- ---------------------------------------------------------------------------

create table calendar_status (
  id                  boolean primary key default true check (id),
  -- null while every calendar can be read
  failure_kind        text check (failure_kind in ('permission', 'not_found')),
  failure_calendar_id text,
  failing_since       timestamptz,
  last_failure_at     timestamptz,
  -- last "calendar access lost" email; kept when access comes back, so a
  -- share that flickers still sends at most one email a day
  alert_emailed_at    timestamptz,
  updated_at          timestamptz not null default now()
);

insert into calendar_status (id) values (true);

alter table calendar_status enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Recording calendar reads
-- ---------------------------------------------------------------------------

-- Records a permission or not-found failure. Returns true when the caller
-- should email the artist: no email yet, or the last one is a day old. The row
-- lock taken by the first update makes concurrent callers wait, so only one of
-- them can claim the email.
create function record_calendar_failure(p_kind text, p_calendar_id text, p_now timestamptz)
returns boolean
language plpgsql
set search_path from current
as $$
declare
  v_send boolean;
begin
  update calendar_status
     set failure_kind        = p_kind,
         failure_calendar_id = p_calendar_id,
         failing_since       = case when failure_kind is null then p_now else failing_since end,
         last_failure_at     = p_now,
         updated_at          = p_now
   where id;

  update calendar_status
     set alert_emailed_at = p_now
   where id
     and (alert_emailed_at is null or alert_emailed_at <= p_now - interval '1 day')
  returning true into v_send;

  return coalesce(v_send, false);
end;
$$;

-- Every calendar could be read: clear the banner. Changes nothing (and writes
-- nothing) while there is no failure on record.
create function record_calendar_ok(p_now timestamptz)
returns void
language sql
set search_path from current
as $$
  update calendar_status
     set failure_kind = null, failure_calendar_id = null, failing_since = null, updated_at = p_now
   where id and failure_kind is not null;
$$;

-- ---------------------------------------------------------------------------
-- 3. change_booking_time
-- ---------------------------------------------------------------------------
-- Moves an accepted booking. The calendar check happens in application code
-- before this call; this function guards against other bookings:
--   1. takes the booking-insert lock of 0004, so it cannot deadlock with a
--      booking being created,
--   2. expires lapsed holds (they are free, edge case 1),
--   3. updates starts_at, ends_at and block_range. bookings_no_overlap compares
--      the new range with every other active booking, never with itself.
-- Returns jsonb:
--   {"result": "changed", "old_starts_at", "old_ends_at", "expired": [ids]}
--   {"result": "slot_taken", "clash_code": ..., "expired": [ids]}   booking unchanged
--   {"result": "not_accepted", "status": ...}                        booking unchanged
--   {"result": "not_found"}

create function change_booking_time(
  p_id          uuid,
  p_starts_at   timestamptz,
  p_ends_at     timestamptz,
  p_block_range tstzrange
) returns jsonb
language plpgsql
set search_path from current
as $$
declare
  v_status   booking_status;
  v_old_from timestamptz;
  v_old_to   timestamptz;
  v_expired  uuid[];
  v_clash    text;
begin
  perform pg_advisory_xact_lock(727431002);

  select status, starts_at, ends_at into v_status, v_old_from, v_old_to
    from bookings where id = p_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_status <> 'accepted' then
    return jsonb_build_object('result', 'not_accepted', 'status', v_status);
  end if;

  with lapsed as (
    update bookings set status = 'expired'
     where status = 'pending' and expires_at <= now()
    returning id
  )
  select coalesce(array_agg(id), '{}') into v_expired from lapsed;

  begin
    update bookings
       set starts_at = p_starts_at, ends_at = p_ends_at, block_range = p_block_range
     where id = p_id;
  exception
    when exclusion_violation then
      select b.code into v_clash
        from bookings b
       where b.id <> p_id
         and b.status in ('pending', 'accepted')
         and b.block_range && p_block_range
       order by b.starts_at
       limit 1;
      return jsonb_build_object('result', 'slot_taken', 'clash_code', v_clash, 'expired', to_jsonb(v_expired));
  end;

  return jsonb_build_object(
    'result', 'changed',
    'old_starts_at', v_old_from,
    'old_ends_at', v_old_to,
    'expired', to_jsonb(v_expired)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. update_admin_settings
-- ---------------------------------------------------------------------------
-- p_settings: the settings columns by name. p_hours: seven objects
-- {weekday, opens_at, closes_at, is_closed}. p_acts: one object per existing
-- act {id, name_mk, name_en, description_mk, description_en, setup_min,
-- teardown_min, is_active, sort_order}. Input is validated by the API (Zod);
-- the table constraints still apply. Raises if a weekday or act is missing.

create function update_admin_settings(p_settings jsonb, p_hours jsonb, p_acts jsonb)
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
-- Rights: the server's role only
-- ---------------------------------------------------------------------------

do $$
declare
  fns text[] := array[
    'record_calendar_failure(text, text, timestamptz)',
    'record_calendar_ok(timestamptz)',
    'change_booking_time(uuid, timestamptz, timestamptz, tstzrange)',
    'update_admin_settings(jsonb, jsonb, jsonb)'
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
    execute 'grant select, insert, update, delete on table calendar_status to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table calendar_status from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table calendar_status from authenticated';
  end if;
end
$$;
