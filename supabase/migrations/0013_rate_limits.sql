-- 0013: rate limits shared by every server instance (plan sections 8.1, 8.2,
-- 14 and 24; README "Decisions", milestone 14).
--
-- Until now each limit was counted in the memory of one server instance. On a
-- serverless host every instance counts on its own and starts from zero, so
-- the limits did little. They are now counted here, by the server only.
--
-- 1. rate_limit_hits: one row per limit ("bucket"), client and time window,
--    with the number of requests in that window. The client is stored only as
--    a keyed hash (HMAC-SHA256, made on the server), never as an IP address or
--    an email address.
-- 2. rate_limit_hit(): counts one request and says whether it is within the
--    limit. Fixed windows: the count starts again at each window boundary.
--    Atomic (insert ... on conflict do update), so parallel requests from
--    several instances are all counted.
-- 3. prune_rate_limits(): deletes windows that ended before a time; the
--    hourly job calls it.
--
-- Same conventions as 0003 and 0005 to 0012: SECURITY INVOKER, unqualified
-- names, "set search_path from current", execute for service_role only, row
-- level security on with no policies.

-- ---------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------

create table rate_limit_hits (
  bucket text not null check (bucket ~ '^[a-z][a-z0-9_]{0,39}$'),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz not null,
  hits integer not null default 1 check (hits >= 1),
  primary key (bucket, key_hash, window_start)
);

create index rate_limit_hits_window_start on rate_limit_hits (window_start);

alter table rate_limit_hits enable row level security;

-- ---------------------------------------------------------------------------
-- 2. Count one request
-- ---------------------------------------------------------------------------

create or replace function rate_limit_hit(
  p_bucket text,
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer,
  p_now timestamptz default now()
)
returns boolean
language plpgsql
set search_path from current
as $$
declare
  v_window timestamptz;
  v_hits integer;
begin
  if p_limit is null or p_limit < 1 or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'rate_limit_hit: limit and window must be at least 1';
  end if;
  v_window := to_timestamp(floor(extract(epoch from p_now) / p_window_seconds) * p_window_seconds);

  insert into rate_limit_hits (bucket, key_hash, window_start, hits)
  values (p_bucket, p_key_hash, v_window, 1)
  on conflict (bucket, key_hash, window_start)
    do update set hits = rate_limit_hits.hits + 1
  returning hits into v_hits;

  return v_hits <= p_limit;
end
$$;

-- ---------------------------------------------------------------------------
-- 3. Housekeeping
-- ---------------------------------------------------------------------------

create or replace function prune_rate_limits(p_before timestamptz)
returns integer
language plpgsql
set search_path from current
as $$
declare
  v_deleted integer;
begin
  delete from rate_limit_hits where window_start < p_before;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end
$$;

-- ---------------------------------------------------------------------------
-- Rights: the server's role only
-- ---------------------------------------------------------------------------

do $$
declare
  fns text[] := array[
    'rate_limit_hit(text, text, integer, integer, timestamptz)',
    'prune_rate_limits(timestamptz)'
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
    execute 'grant select, insert, update, delete on table rate_limit_hits to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table rate_limit_hits from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table rate_limit_hits from authenticated';
  end if;
end
$$;
