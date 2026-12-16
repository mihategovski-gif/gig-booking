-- Milestone 13: client cancel and reschedule (plan section 24).
--
-- 1. settings: client_change_days (the online change deadline, owner's
--    decision: 3 calendar days), contact_email and contact_phone (shown to
--    clients; the contact email is the Reply-To of client emails).
-- 2. bookings: cancelled_by ('artist' or 'client'), cancel_reason (the
--    client's optional reason) and the one-time change link (its SHA-256 hash
--    and when it stops working). Existing cancelled bookings were all
--    cancelled by the artist.
-- 3. booking_changes: the history of cancels, withdrawals and time changes,
--    by the artist or the client. A cancellation is recorded by a trigger, so
--    every path that cancels (admin, client) is covered; time changes are
--    recorded by the two functions that change times.
-- 4. issue_manage_token: stores a new change link unless one was sent less
--    than the minimum gap ago (one link per booking per 5 minutes, enforced
--    here so it holds across server instances).
-- 5. client_cancel_booking and client_reschedule_booking: the client's
--    actions in one transaction each. They lock the booking row and re-check
--    the link, the status and the deadline inside the transaction (edge cases
--    19, 22 and 23), and void the link after a successful action.
-- 6. change_booking_time (0005) is replaced to also record the artist's time
--    change in booking_changes. Same behaviour otherwise.
-- 7. update_admin_settings is replaced so it saves the three new settings.
--    When the caller does not send them (the previous version of the code,
--    during a deploy) the stored values are kept, as 0006, 0009 and 0010 do.
--
-- Same conventions as 0003 and 0005 to 0010: SECURITY INVOKER, unqualified
-- names, "set search_path from current", execute for service_role only.
-- Deadlines compare local calendar dates in the artist's timezone, read from
-- settings inside each function.

-- ---------------------------------------------------------------------------
-- 1. Settings
-- ---------------------------------------------------------------------------

alter table settings
  add column client_change_days integer not null default 3
  check (client_change_days between 0 and 365);

alter table settings
  add column contact_email text
  check (contact_email is null or (char_length(contact_email) <= 200 and contact_email ~ '^[^@\s]+@[^@\s]+$'));

alter table settings
  add column contact_phone text
  check (contact_phone is null or char_length(contact_phone) between 3 and 40);

-- ---------------------------------------------------------------------------
-- 2. Bookings
-- ---------------------------------------------------------------------------

alter table bookings
  add column cancelled_by text check (cancelled_by in ('artist', 'client')),
  add column cancel_reason text check (char_length(cancel_reason) <= 500),
  add column manage_token_hash text unique,
  add column manage_token_expires_at timestamptz;

update bookings set cancelled_by = 'artist' where status = 'cancelled' and cancelled_by is null;

-- Whoever cancels without saying who is the artist (admin Cancel, older code).
create function bookings_default_cancelled_by()
returns trigger
language plpgsql
set search_path from current
as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' and new.cancelled_by is null then
    new.cancelled_by := 'artist';
  end if;
  return new;
end;
$$;

create trigger bookings_default_cancelled_by
  before update of status on bookings
  for each row execute function bookings_default_cancelled_by();

-- ---------------------------------------------------------------------------
-- 3. booking_changes
-- ---------------------------------------------------------------------------

create table booking_changes (
  id            uuid primary key default gen_random_uuid(),
  booking_id    uuid        not null references bookings (id) on delete cascade,
  actor         text        not null check (actor in ('artist', 'client')),
  kind          text        not null check (kind in ('cancel', 'withdraw', 'reschedule')),
  old_starts_at timestamptz not null,
  new_starts_at timestamptz,
  reason        text        check (char_length(reason) <= 500),
  created_at    timestamptz not null default now(),
  check ((kind = 'reschedule') = (new_starts_at is not null))
);

create index booking_changes_booking on booking_changes (booking_id, created_at);
create index booking_changes_created on booking_changes (created_at);

alter table booking_changes enable row level security;

-- Every cancellation, whatever cancelled it. A client withdrawing a pending
-- request is a 'withdraw'; everything else is a 'cancel'.
create function bookings_record_cancel()
returns trigger
language plpgsql
set search_path from current
as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    insert into booking_changes (booking_id, actor, kind, old_starts_at, reason)
    values (
      new.id,
      coalesce(new.cancelled_by, 'artist'),
      case when old.status = 'pending' and new.cancelled_by = 'client' then 'withdraw' else 'cancel' end,
      new.starts_at,
      new.cancel_reason
    );
  end if;
  return null;
end;
$$;

create trigger bookings_record_cancel
  after update of status on bookings
  for each row execute function bookings_record_cancel();

-- ---------------------------------------------------------------------------
-- 4. issue_manage_token
-- ---------------------------------------------------------------------------
-- Stores the hash of a new change link for booking p_id, replacing any older
-- link, unless the current link expires after p_not_before (it was sent too
-- recently). Returns true when stored.

create function issue_manage_token(p_id uuid, p_hash text, p_expires_at timestamptz, p_not_before timestamptz)
returns boolean
language plpgsql
set search_path from current
as $$
declare
  v_done boolean;
begin
  update bookings
     set manage_token_hash = p_hash, manage_token_expires_at = p_expires_at
   where id = p_id
     and (manage_token_expires_at is null or manage_token_expires_at <= p_not_before)
  returning true into v_done;
  return coalesce(v_done, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Client actions
-- ---------------------------------------------------------------------------
-- Both return jsonb {"result": ...}:
--   invalid_link    the link is unknown, expired or already used
--   not_changeable  status, past gig or no email: nothing can be done online
--   too_late        the gig is closer than client_change_days
--   not_found
-- client_cancel_booking also: cancelled (accepted gig), withdrawn (pending).
-- client_reschedule_booking also: changed (with old times and expired holds),
-- slot_taken (another booking is in the way), too_soon (the new date is
-- closer than client_change_days), invalid (the length would change).

create function client_cancel_booking(p_id uuid, p_token_hash text, p_reason text, p_now timestamptz)
returns jsonb
language plpgsql
set search_path from current
as $$
declare
  v      record;
  v_zone text;
  v_days integer;
begin
  select status, starts_at, expires_at, email, manage_token_hash, manage_token_expires_at
    into v
    from bookings where id = p_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v.manage_token_hash is null or v.manage_token_hash <> p_token_hash or v.manage_token_expires_at <= p_now then
    return jsonb_build_object('result', 'invalid_link');
  end if;
  if v.email is null or v.starts_at <= p_now then
    return jsonb_build_object('result', 'not_changeable');
  end if;

  if v.status = 'pending' then
    if v.expires_at <= p_now then
      return jsonb_build_object('result', 'not_changeable');
    end if;
    update bookings
       set status = 'cancelled', cancelled_by = 'client', cancel_reason = p_reason,
           manage_token_hash = null, manage_token_expires_at = null
     where id = p_id;
    return jsonb_build_object('result', 'withdrawn');
  end if;

  if v.status <> 'accepted' then
    return jsonb_build_object('result', 'not_changeable');
  end if;

  select timezone, client_change_days into v_zone, v_days from settings where id;
  if (v.starts_at at time zone v_zone)::date - (p_now at time zone v_zone)::date < v_days then
    return jsonb_build_object('result', 'too_late');
  end if;

  update bookings
     set status = 'cancelled', cancelled_by = 'client', cancel_reason = p_reason,
         manage_token_hash = null, manage_token_expires_at = null
   where id = p_id;
  return jsonb_build_object('result', 'cancelled');
end;
$$;

create function client_reschedule_booking(
  p_id          uuid,
  p_token_hash  text,
  p_starts_at   timestamptz,
  p_ends_at     timestamptz,
  p_block_range tstzrange,
  p_now         timestamptz
) returns jsonb
language plpgsql
set search_path from current
as $$
declare
  v         record;
  v_zone    text;
  v_days    integer;
  v_today   date;
  v_expired uuid[];
  v_clash   text;
begin
  -- Same lock as booking creation and Change time (0004, 0005): no deadlocks.
  perform pg_advisory_xact_lock(727431002);

  select status, starts_at, ends_at, email, manage_token_hash, manage_token_expires_at
    into v
    from bookings where id = p_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v.manage_token_hash is null or v.manage_token_hash <> p_token_hash or v.manage_token_expires_at <= p_now then
    return jsonb_build_object('result', 'invalid_link');
  end if;
  if v.email is null or v.starts_at <= p_now or v.status <> 'accepted' then
    return jsonb_build_object('result', 'not_changeable');
  end if;
  if p_ends_at - p_starts_at <> v.ends_at - v.starts_at then
    return jsonb_build_object('result', 'invalid');
  end if;

  select timezone, client_change_days into v_zone, v_days from settings where id;
  v_today := (p_now at time zone v_zone)::date;
  if (v.starts_at at time zone v_zone)::date - v_today < v_days then
    return jsonb_build_object('result', 'too_late');
  end if;
  if (p_starts_at at time zone v_zone)::date - v_today < v_days then
    return jsonb_build_object('result', 'too_soon');
  end if;

  with lapsed as (
    update bookings set status = 'expired'
     where status = 'pending' and expires_at <= p_now
    returning id
  )
  select coalesce(array_agg(id), '{}') into v_expired from lapsed;

  begin
    update bookings
       set starts_at = p_starts_at, ends_at = p_ends_at, block_range = p_block_range,
           manage_token_hash = null, manage_token_expires_at = null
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

  insert into booking_changes (booking_id, actor, kind, old_starts_at, new_starts_at)
  values (p_id, 'client', 'reschedule', v.starts_at, p_starts_at);

  return jsonb_build_object(
    'result', 'changed',
    'old_starts_at', v.starts_at,
    'old_ends_at', v.ends_at,
    'expired', to_jsonb(v_expired)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. change_booking_time: as in 0005, plus the history row
-- ---------------------------------------------------------------------------

create or replace function change_booking_time(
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

  insert into booking_changes (booking_id, actor, kind, old_starts_at, new_starts_at)
  values (p_id, 'artist', 'reschedule', v_old_from, p_starts_at);

  return jsonb_build_object(
    'result', 'changed',
    'old_starts_at', v_old_from,
    'old_ends_at', v_old_to,
    'expired', to_jsonb(v_expired)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. update_admin_settings: as in 0010, plus the three new settings
-- ---------------------------------------------------------------------------

create or replace function update_admin_settings(p_settings jsonb, p_hours jsonb, p_acts jsonb)
returns void
language plpgsql
set search_path from current
as $$
declare
  v_count integer;
begin
  update settings
     set timezone                 = p_settings->>'timezone',
         slot_step_min            = (p_settings->>'slot_step_min')::integer,
         duration_step_min        = (p_settings->>'duration_step_min')::integer,
         min_hours                = (p_settings->>'min_hours')::numeric,
         max_hours                = (p_settings->>'max_hours')::numeric,
         min_notice_hours         = (p_settings->>'min_notice_hours')::integer,
         horizon_days             = (p_settings->>'horizon_days')::integer,
         pending_expiry_hours     = (p_settings->>'pending_expiry_hours')::integer,
         review_link_days         = (p_settings->>'review_link_days')::integer,
         retention_months         = coalesce((p_settings->>'retention_months')::integer, retention_months),
         enquiry_retention_months = coalesce((p_settings->>'enquiry_retention_months')::integer, enquiry_retention_months),
         gallery_max_upload_mb    = coalesce((p_settings->>'gallery_max_upload_mb')::integer, gallery_max_upload_mb),
         video_hosts              = case
                                      when p_settings ? 'video_hosts'
                                        then array(select jsonb_array_elements_text(p_settings->'video_hosts'))
                                      else video_hosts
                                    end,
         client_change_days       = coalesce((p_settings->>'client_change_days')::integer, client_change_days),
         contact_email            = case
                                      when p_settings ? 'contact_email' then nullif(btrim(p_settings->>'contact_email'), '')
                                      else contact_email
                                    end,
         contact_phone            = case
                                      when p_settings ? 'contact_phone' then nullif(btrim(p_settings->>'contact_phone'), '')
                                      else contact_phone
                                    end,
         blocking_calendar_ids    = array(select jsonb_array_elements_text(p_settings->'blocking_calendar_ids')),
         gigs_calendar_id         = nullif(p_settings->>'gigs_calendar_id', ''),
         social_links             = p_settings->'social_links',
         service_area             = p_settings->>'service_area',
         updated_at               = now()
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
    'bookings_default_cancelled_by()',
    'bookings_record_cancel()',
    'issue_manage_token(uuid, text, timestamptz, timestamptz)',
    'client_cancel_booking(uuid, text, text, timestamptz)',
    'client_reschedule_booking(uuid, text, timestamptz, timestamptz, tstzrange, timestamptz)'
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
    execute 'grant select, insert, update, delete on table booking_changes to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table booking_changes from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table booking_changes from authenticated';
  end if;
end
$$;
