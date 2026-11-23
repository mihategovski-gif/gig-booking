-- Milestone 8: reviews (plan section 11).
--
-- submit_review: saves a client's review from a review link in one
-- transaction. The link is valid while
--   - a booking carries the SHA-256 hash of the token (review_token_hash),
--   - that booking is still accepted (a gig cancelled after the link was sent
--     can no longer be reviewed),
--   - now is within settings.review_link_days after the gig's end,
--   - the booking has no review yet (at most one per booking; the unique
--     constraint on reviews.booking_id settles two submits at the same time).
-- Returns {"result": "created", "id": ...}, {"result": "exists"} or
-- {"result": "invalid"}.
--
-- The rest (finding gigs due a review request, recording that a request was
-- sent, moderation) are single-row reads and updates the server does directly.
--
-- published_reviews gets the gig's start as a new last column (see below).
--
-- Same conventions as 0003, 0005 and 0006: SECURITY INVOKER, unqualified
-- names, "set search_path from current", execute for service_role only.

create function submit_review(
  p_token_hash   text,
  p_rating       integer,
  p_body         text,
  p_display_name text,
  p_now          timestamptz
)
returns jsonb
language plpgsql
set search_path from current
as $$
declare
  v_booking_id uuid;
  v_status     booking_status;
  v_ends_at    timestamptz;
  v_days       integer;
  v_id         uuid;
begin
  -- The row lock makes two submits for the same booking take turns.
  select id, status, ends_at into v_booking_id, v_status, v_ends_at
    from bookings
   where review_token_hash = p_token_hash
   for update;

  if v_booking_id is null or v_status <> 'accepted' then
    return jsonb_build_object('result', 'invalid');
  end if;

  select review_link_days into v_days from settings where id;
  if p_now > v_ends_at + make_interval(days => v_days) then
    return jsonb_build_object('result', 'invalid');
  end if;

  if exists (select 1 from reviews where booking_id = v_booking_id) then
    return jsonb_build_object('result', 'exists');
  end if;

  insert into reviews (booking_id, rating, body, display_name)
  values (v_booking_id, p_rating, p_body, p_display_name)
  returning id into v_id;

  return jsonb_build_object('result', 'created', 'id', v_id);
exception
  when unique_violation then
    return jsonb_build_object('result', 'exists');
end;
$$;

-- ---------------------------------------------------------------------------
-- published_reviews: add the gig's start
-- ---------------------------------------------------------------------------
-- gig_month is truncated in the database session's timezone (UTC), so a gig
-- starting just after midnight on the 1st, Skopje time, would show the
-- previous month. The new last column lets the site take the month in the
-- artist's timezone. Only the month is ever shown. Existing columns are
-- unchanged, so code reading the view keeps working.

create or replace view published_reviews with (security_invoker = true) as
select
  r.id,
  r.rating,
  r.body,
  r.display_name,
  r.artist_reply,
  r.created_at,
  b.event_type,
  date_trunc('month', b.starts_at) as gig_month,
  (select array_agg(ba.act_id order by a.sort_order)
     from booking_acts ba join acts a on a.id = ba.act_id
    where ba.booking_id = b.id) as act_ids,
  b.starts_at as gig_starts_at
from reviews r
join bookings b on b.id = r.booking_id
where r.status = 'approved';

-- ---------------------------------------------------------------------------
-- Rights: the server's role only
-- ---------------------------------------------------------------------------

do $$
declare
  f text := 'submit_review(text, integer, text, text, timestamptz)';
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
