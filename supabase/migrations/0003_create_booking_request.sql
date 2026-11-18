-- create_booking_request: step 4 and 5 of POST /api/bookings (plan section 8.1)
-- in one transaction.
--
-- Request-handling code reaches the database only through the Supabase API
-- (secret key), which runs each call in its own transaction. A function is the
-- way to do several statements atomically there:
--
--   1. mark lapsed pending bookings as expired (edge case 1),
--   2. insert the booking and its booking_acts rows,
--   3. on an overlap (SQLSTATE 23P01 from bookings_no_overlap): if the clashing
--      booking has the same email, start and end and is less than 2 minutes
--      old, return it (edge case 8); otherwise report the slot as taken
--      (edge case 12).
--
-- Returns jsonb:
--   {"result": "created",    "id": ..., "code": ..., "expired": [ids]}
--   {"result": "duplicate",  "id": ..., "code": ..., "expired": [ids]}
--   {"result": "slot_taken",                         "expired": [ids]}
--   {"result": "code_taken",                         "expired": [ids]}  -- caller retries with a new code
-- "expired" lists the bookings step 1 marked expired; the caller deletes their
-- calendar events and emails their clients.
--
-- The free-slot check against Google Calendar happens in application code
-- before this call. This function only guards against other bookings.
--
-- SECURITY INVOKER: it runs with the caller's table rights. Only the server's
-- role (service_role) may execute it. Names are unqualified, like 0001, so the
-- tests can run it in a throwaway schema; "set search_path from current" pins
-- the schema the migration ran in.

create function create_booking_request(
  p_code          text,
  p_starts_at     timestamptz,
  p_ends_at       timestamptz,
  p_block_range   tstzrange,
  p_expires_at    timestamptz,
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
  v_expired  uuid[];
  v_id       uuid;
  v_dup_id   uuid;
  v_dup_code text;
begin
  if p_act_ids is null or cardinality(p_act_ids) = 0 then
    raise exception 'a booking needs at least one act' using errcode = '22023';
  end if;

  -- 1. Lapsed holds no longer block. Only rows this statement changes are
  --    returned, so a booking is never reported as expired twice.
  with lapsed as (
    update bookings
       set status = 'expired'
     where status = 'pending'
       and expires_at <= now()
    returning id
  )
  select coalesce(array_agg(id), '{}') into v_expired from lapsed;

  -- 2. Insert. The inner block is a savepoint: on failure only the insert is
  --    undone, step 1 stays.
  begin
    insert into bookings (
      code, source, status, starts_at, ends_at, block_range, expires_at,
      client_name, email, phone, event_type, venue_name, venue_address,
      guests, notes, locale
    ) values (
      p_code, 'web', 'pending', p_starts_at, p_ends_at, p_block_range, p_expires_at,
      p_client_name, p_email, p_phone, p_event_type, p_venue_name, p_venue_address,
      p_guests, p_notes, p_locale
    )
    returning id into v_id;

    insert into booking_acts (booking_id, act_id)
    select v_id, a from unnest(p_act_ids) as a;

    return jsonb_build_object('result', 'created', 'id', v_id, 'code', p_code, 'expired', to_jsonb(v_expired));
  exception
    when exclusion_violation then
      -- 3. Same person pressing send twice: hand back the first booking.
      select b.id, b.code into v_dup_id, v_dup_code
        from bookings b
       where b.status = 'pending'
         and lower(b.email) = lower(p_email)
         and b.starts_at = p_starts_at
         and b.ends_at = p_ends_at
         and b.created_at > now() - interval '2 minutes'
       order by b.created_at
       limit 1;
      if v_dup_id is not null then
        return jsonb_build_object('result', 'duplicate', 'id', v_dup_id, 'code', v_dup_code, 'expired', to_jsonb(v_expired));
      end if;
      return jsonb_build_object('result', 'slot_taken', 'expired', to_jsonb(v_expired));
    when unique_violation then
      -- The random booking code already exists (about 1 in 10^14).
      return jsonb_build_object('result', 'code_taken', 'expired', to_jsonb(v_expired));
  end;
end;
$$;

-- Functions are executable by everyone by default, and Supabase also grants
-- them to its API roles. Only the server may call this one.
revoke all on function create_booking_request(
  text, timestamptz, timestamptz, tstzrange, timestamptz, text, text, text,
  text, text, text, integer, text, text, text[]
) from public;

do $$
declare
  sig text := 'create_booking_request(text, timestamptz, timestamptz, tstzrange, timestamptz, '
           || 'text, text, text, text, text, text, integer, text, text, text[])';
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function ' || sig || ' from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function ' || sig || ' from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function ' || sig || ' to service_role';
  end if;
end
$$;
