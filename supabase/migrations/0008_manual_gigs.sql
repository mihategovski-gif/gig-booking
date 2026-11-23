-- Milestone 9: manual gigs (plan section 19).
--
-- create_manual_gig: the artist adds a gig agreed by phone or in person, in
-- one transaction:
--   1. takes the booking-insert lock of 0004, so it takes turns with booking
--      creation, Change time and the hourly job and cannot deadlock with them,
--   2. expires lapsed holds (they are free, edge case 1),
--   3. inserts the booking (source 'manual', status 'accepted', decided_at
--      and expires_at = now) and its booking_acts rows.
-- A manual gig may not overlap another pending or accepted booking. There is
-- no override (edge case 13): on an overlap the function returns the code of
-- the clashing booking so admin can name it.
--
-- Returns jsonb:
--   {"result": "created",    "id": ..., "code": ..., "expired": [ids]}
--   {"result": "slot_taken", "clash_code": ...,      "expired": [ids]}
--   {"result": "code_taken",                         "expired": [ids]}  -- caller retries with a new code
--
-- The check against Google Calendar and blocked periods (a warning with "Add
-- anyway") happens in application code before this call.
--
-- Blocked dates (section 20) need no function: adding, editing and deleting a
-- block is a single-row write to blocked_periods, which 0001 created and 0002
-- opened to the server's role.
--
-- Same conventions as 0003, 0005, 0006 and 0007: SECURITY INVOKER, unqualified
-- names, "set search_path from current", execute for service_role only.

create function create_manual_gig(
  p_code          text,
  p_starts_at     timestamptz,
  p_ends_at       timestamptz,
  p_block_range   tstzrange,
  p_client_name   text,
  p_email         text,
  p_phone         text,
  p_event_type    text,
  p_venue_name    text,
  p_venue_address text,
  p_guests        integer,
  p_notes         text,
  p_locale        text,
  p_act_ids       text[]
) returns jsonb
language plpgsql
set search_path from current
as $$
declare
  v_expired uuid[];
  v_id      uuid;
  v_clash   text;
begin
  if p_act_ids is null or cardinality(p_act_ids) = 0 then
    raise exception 'a booking needs at least one act' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(727431002);

  with lapsed as (
    update bookings
       set status = 'expired'
     where status = 'pending'
       and expires_at <= now()
    returning id
  )
  select coalesce(array_agg(id), '{}') into v_expired from lapsed;

  -- The inner block is a savepoint: on failure only the insert is undone.
  begin
    insert into bookings (
      code, source, status, starts_at, ends_at, block_range, expires_at, decided_at,
      client_name, email, phone, event_type, venue_name, venue_address,
      guests, notes, locale
    ) values (
      p_code, 'manual', 'accepted', p_starts_at, p_ends_at, p_block_range, now(), now(),
      p_client_name, p_email, p_phone, p_event_type, p_venue_name, p_venue_address,
      p_guests, p_notes, p_locale
    )
    returning id into v_id;

    insert into booking_acts (booking_id, act_id)
    select v_id, a from unnest(p_act_ids) as a;

    return jsonb_build_object('result', 'created', 'id', v_id, 'code', p_code, 'expired', to_jsonb(v_expired));
  exception
    when exclusion_violation then
      select b.code into v_clash
        from bookings b
       where b.status in ('pending', 'accepted')
         and b.block_range && p_block_range
       order by b.starts_at
       limit 1;
      return jsonb_build_object('result', 'slot_taken', 'clash_code', v_clash, 'expired', to_jsonb(v_expired));
    when unique_violation then
      return jsonb_build_object('result', 'code_taken', 'expired', to_jsonb(v_expired));
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Rights: the server's role only
-- ---------------------------------------------------------------------------

do $$
declare
  f text := 'create_manual_gig(text, timestamptz, timestamptz, tstzrange, text, text, text, '
         || 'text, text, text, integer, text, text, text[])';
begin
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
end
$$;
