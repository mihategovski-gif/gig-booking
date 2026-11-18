-- create_booking_request: take a lock before inserting.
--
-- Two transactions that insert overlapping bookings at the same moment can
-- deadlock on the exclusion constraint bookings_no_overlap: each sees the
-- other's uncommitted row and waits for the other to finish. PostgreSQL then
-- aborts one of them with "deadlock detected" (40P01) instead of the overlap
-- error (23P01), and the API answered 503 instead of 409 (seen in the
-- two-browser test of milestone 5).
--
-- A transaction-level advisory lock makes booking inserts take turns. The
-- second one then sees the first one's committed row and gets 23P01, which the
-- function turns into "slot_taken" or "duplicate" as before. One artist gets
-- few requests, so the wait is a few milliseconds at most. The lock is released
-- when the transaction ends.
--
-- Same signature as 0003, so CREATE OR REPLACE keeps its owner and its grants
-- (execute for service_role only).

create or replace function create_booking_request(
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

  -- Booking writes take turns (see above). 727431002 is this app's key for
  -- booking inserts; 727431001 is the migration runner's.
  perform pg_advisory_xact_lock(727431002);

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
