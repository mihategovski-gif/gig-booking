-- Gig booking app: initial schema (PostgreSQL 15+, Supabase)
-- All timestamps are stored in UTC (timestamptz). Local time is derived
-- from settings.timezone in application code.

create extension if not exists btree_gist;

-- ---------------------------------------------------------------------------
-- Types
-- ---------------------------------------------------------------------------

create type booking_status as enum ('pending', 'accepted', 'declined', 'cancelled', 'expired');
create type review_status  as enum ('pending', 'approved', 'hidden');
create type enquiry_status as enum ('new', 'answered', 'closed');

-- ---------------------------------------------------------------------------
-- settings: exactly one row
-- ---------------------------------------------------------------------------

create table settings (
  id                    boolean primary key default true check (id),
  timezone              text        not null default 'Europe/Skopje',
  slot_step_min         integer     not null default 30  check (slot_step_min in (15, 30, 60)),
  duration_step_min     integer     not null default 30  check (duration_step_min in (30, 60)),
  min_hours             numeric(3,1) not null default 1  check (min_hours > 0),
  max_hours             numeric(3,1) not null default 8  check (max_hours >= min_hours),
  min_notice_hours      integer     not null default 48  check (min_notice_hours >= 0),
  horizon_days          integer     not null default 540 check (horizon_days > 0),
  pending_expiry_hours  integer     not null default 72  check (pending_expiry_hours > 0),
  review_link_days      integer     not null default 60  check (review_link_days > 0),
  blocking_calendar_ids text[]      not null default '{}',
  gigs_calendar_id      text,
  -- {"instagram": "https://...", "youtube": "https://..."}; empty = no link shown
  social_links          jsonb       not null default '{}'::jsonb,
  -- City or region named in page titles and descriptions, e.g. 'Skopje'
  service_area          text        not null default '',
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- bookable_hours: one row per weekday (ISO: 1 = Monday ... 7 = Sunday)
-- closes_at <= opens_at means the window runs past midnight into the next day.
-- ---------------------------------------------------------------------------

create table bookable_hours (
  weekday   smallint primary key check (weekday between 1 and 7),
  opens_at  time     not null default '10:00',
  closes_at time     not null default '02:00',
  is_closed boolean  not null default false
);

-- ---------------------------------------------------------------------------
-- acts: DJ, Piano
-- ---------------------------------------------------------------------------

create table acts (
  id             text     primary key check (id ~ '^[a-z][a-z0-9_]*$'),
  name_mk        text     not null,
  name_en        text     not null,
  description_mk text     not null default '',
  description_en text     not null default '',
  setup_min      integer  not null check (setup_min >= 0),
  teardown_min   integer  not null check (teardown_min >= 0),
  is_active      boolean  not null default true,
  sort_order     smallint not null default 0
);

-- ---------------------------------------------------------------------------
-- bookings
-- starts_at / ends_at : the gig itself
-- block_range         : the gig plus setup before and teardown after,
--                       fixed when the booking is created
-- ---------------------------------------------------------------------------

create table bookings (
  id                   uuid primary key default gen_random_uuid(),
  code                 text           not null unique,          -- public status-page id, random
  source               text           not null default 'web' check (source in ('web', 'manual')),
  status               booking_status not null default 'pending',

  starts_at            timestamptz    not null,
  ends_at              timestamptz    not null,
  block_range          tstzrange      not null,
  expires_at           timestamptz    not null,                 -- when a pending request lapses

  client_name          text           not null check (char_length(client_name) between 1 and 120),
  email                text           check (email ~ '^[^@\s]+@[^@\s]+$'),
  phone                text           check (char_length(phone) between 5 and 40),
  event_type           text           not null check (char_length(event_type) between 1 and 80),
  venue_name           text           not null check (char_length(venue_name) between 1 and 160),
  venue_address        text           check (char_length(venue_address) between 1 and 300),
  guests               integer        check (guests > 0),
  notes                text           check (char_length(notes) <= 2000),
  locale               text           not null default 'mk' check (locale in ('mk', 'en')),

  artist_message       text           check (char_length(artist_message) <= 1000),  -- sent with accept/decline
  decided_at           timestamptz,

  google_event_id      text,
  calendar_sync_failed boolean        not null default false,

  review_token_hash    text unique,   -- SHA-256 of the emailed review token; null until requested
  review_requested_at  timestamptz,

  created_at           timestamptz    not null default now(),

  constraint bookings_time_order   check (ends_at > starts_at),

  -- Requests from the website must carry full contact details. Gigs the artist
  -- adds by hand (source = 'manual') may leave email, phone and address empty.
  constraint bookings_web_contact  check (
    source = 'manual'
    or (email is not null and phone is not null and venue_address is not null)
  ),
  constraint bookings_block_covers check (block_range @> tstzrange(starts_at, ends_at)),

  -- No two active bookings may overlap, buffers included. A second insert for
  -- the same slot fails with SQLSTATE 23P01; the API maps that to HTTP 409.
  constraint bookings_no_overlap exclude using gist (block_range with &&)
    where (status in ('pending', 'accepted'))
);

create index bookings_status_starts_idx on bookings (status, starts_at);
create index bookings_pending_expiry_idx on bookings (expires_at) where status = 'pending';
create index bookings_review_due_idx on bookings (ends_at)
  where status = 'accepted' and review_requested_at is null;

-- ---------------------------------------------------------------------------
-- booking_acts: which acts a booking includes (one or more)
-- "At least one act" is enforced by the API, which inserts the booking and
-- its acts in a single transaction.
-- ---------------------------------------------------------------------------

create table booking_acts (
  booking_id uuid not null references bookings (id) on delete cascade,
  act_id     text not null references acts (id) on delete restrict,
  primary key (booking_id, act_id)
);

create index booking_acts_act_idx on booking_acts (act_id);

-- ---------------------------------------------------------------------------
-- reviews: at most one per booking
-- ---------------------------------------------------------------------------

create table reviews (
  id           uuid primary key default gen_random_uuid(),
  booking_id   uuid          not null unique references bookings (id) on delete cascade,
  rating       smallint      not null check (rating between 1 and 5),
  body         text          not null check (char_length(body) between 1 and 1000),
  display_name text          not null check (char_length(display_name) between 1 and 60),
  status       review_status not null default 'pending',
  artist_reply text          check (char_length(artist_reply) <= 1000),
  created_at   timestamptz   not null default now(),
  decided_at   timestamptz
);

create index reviews_status_created_idx on reviews (status, created_at desc);

-- The client's rating, text and name can never be changed after submission.
create function reviews_lock_client_fields() returns trigger
language plpgsql as $$
begin
  if new.rating       is distinct from old.rating
  or new.body         is distinct from old.body
  or new.display_name is distinct from old.display_name
  or new.booking_id   is distinct from old.booking_id then
    raise exception 'review rating, body, display_name and booking_id are immutable';
  end if;
  return new;
end;
$$;

create trigger reviews_lock_client_fields
  before update on reviews
  for each row execute function reviews_lock_client_fields();

-- ---------------------------------------------------------------------------
-- blocked_periods: time the artist blocks by hand in admin (holidays, time off)
-- These count as busy in availability. They do not cancel existing bookings.
-- ---------------------------------------------------------------------------

create table blocked_periods (
  id         uuid primary key default gen_random_uuid(),
  starts_at  timestamptz not null,
  ends_at    timestamptz not null,
  note       text        check (char_length(note) <= 200),   -- private, never shown publicly
  created_at timestamptz not null default now(),
  constraint blocked_periods_time_order check (ends_at > starts_at)
);

create index blocked_periods_ends_idx on blocked_periods (ends_at);

-- ---------------------------------------------------------------------------
-- enquiries: "ask anyway" messages for dates that show no free slot
-- An enquiry never holds a slot and never creates a calendar event.
-- ---------------------------------------------------------------------------

create table enquiries (
  id              uuid primary key default gen_random_uuid(),
  status          enquiry_status not null default 'new',
  desired_date    date           not null,
  preferred_start time,
  hours           numeric(3,1)   check (hours > 0),
  act_ids         text[]         not null default '{}',     -- validated against acts by the API
  client_name     text           not null check (char_length(client_name) between 1 and 120),
  email           text           not null check (email ~ '^[^@\s]+@[^@\s]+$'),
  phone           text           check (char_length(phone) between 5 and 40),
  message         text           check (char_length(message) <= 2000),
  locale          text           not null default 'mk' check (locale in ('mk', 'en')),
  booking_id      uuid           references bookings (id) on delete set null,  -- set when turned into a gig
  created_at      timestamptz    not null default now()
);

create index enquiries_status_created_idx on enquiries (status, created_at desc);

-- ---------------------------------------------------------------------------
-- gallery_items: photos (files in the public storage bucket "gallery") and
-- videos (links to an external host, embedded on the page)
-- ---------------------------------------------------------------------------

create table gallery_items (
  id           uuid primary key default gen_random_uuid(),
  kind         text     not null check (kind in ('image', 'video')),
  image_path   text,          -- path inside the "gallery" bucket; for a video, its optional poster image
  video_url    text     check (video_url ~ '^https://'),
  image_width  integer  check (image_width > 0),
  image_height integer  check (image_height > 0),
  caption_mk   text     not null default '' check (char_length(caption_mk) <= 200),  -- also the alt text
  caption_en   text     not null default '' check (char_length(caption_en) <= 200),
  event_type   text     check (char_length(event_type) <= 80),
  act_id       text     references acts (id) on delete set null,
  sort_order   integer  not null default 0,
  is_published boolean  not null default true,
  created_at   timestamptz not null default now(),
  constraint gallery_items_media check (
    (kind = 'image' and image_path is not null and video_url is null)
    or (kind = 'video' and video_url is not null)
  )
);

create index gallery_items_public_idx on gallery_items (sort_order, created_at desc) where is_published;

-- ---------------------------------------------------------------------------
-- Public read models: only columns that are safe to show on the site
-- ---------------------------------------------------------------------------

create view published_reviews with (security_invoker = true) as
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
    where ba.booking_id = b.id) as act_ids
from reviews r
join bookings b on b.id = r.booking_id
where r.status = 'approved';

create view review_stats with (security_invoker = true) as
select count(*)::integer as review_count,
       round(avg(rating), 1) as average_rating
from reviews
where status = 'approved';

-- ---------------------------------------------------------------------------
-- Access: every table is reached only by the server with the service-role key.
-- Row level security is on with no policies, so the public API key reads nothing.
-- ---------------------------------------------------------------------------

alter table settings       enable row level security;
alter table bookable_hours enable row level security;
alter table acts           enable row level security;
alter table bookings       enable row level security;
alter table booking_acts   enable row level security;
alter table reviews        enable row level security;
alter table blocked_periods enable row level security;
alter table enquiries      enable row level security;
alter table gallery_items  enable row level security;

-- ---------------------------------------------------------------------------
-- Seed data (placeholder values the artist confirms in admin)
-- ---------------------------------------------------------------------------

insert into settings (id) values (true);

insert into bookable_hours (weekday)
select generate_series(1, 7);

insert into acts (id, name_mk, name_en, setup_min, teardown_min, sort_order) values
  ('dj',     'Диџеј',  'DJ',     90, 60, 1),
  ('piano',  'Пијано', 'Piano',  30, 15, 2);
