# Gig Booking App: Implementation Plan

Version: 2026-12-02 (piano-only scope change; up to several admin addresses; client cancel and reschedule). Act offered: piano only. Audience: a coding agent implementing the app from scratch.

## 0. How to use this document

- Build exactly what is specified. Do not add features listed under "Out of scope".
- Starting state: the repository already contains this file, `AGENTS.md`, `CLAUDE.md`, `BUILD_GUIDE.md` (the owner's setup guide), `PROGRESS.md`, `README.md`, `.env.example`, `.gitignore` and `supabase/migrations/0001_init.sql`. Keep all of them. `create-next-app` refuses to run in a folder that already has files, so in milestone 1 scaffold Next.js in a temporary folder and move the result in, merging `.gitignore` and `README.md` rather than overwriting them.
- After each milestone, tick it in `PROGRESS.md` and note the date and anything the owner must check.
- The owner's secrets are in `.env.local`. Never print, log or commit that file.
- Follow the milestones in section 17 in order. Do not start a milestone until the previous one passes its "done when" check.
- Values marked `[DEFAULT]` are placeholders the artist will confirm. Implement them as editable settings, never as hard-coded constants.
- Text in `[BRACKETS]` in UI copy is a content placeholder (artist name, descriptions). Keep it in the message files so it is easy to replace.
- The database schema in Appendix A has been tested on PostgreSQL 16. Use it as is for the first migration, and apply it with `npm run db:setup` (section 3, Database automation). Any later schema change goes in a new migration file.
- If something is ambiguous, choose the simplest behaviour consistent with sections 4 to 13 and 19 to 23 and record the decision in `README.md` under "Decisions".

## 1. Product summary

A website for one musician who plays live piano. A client:

1. chooses a length in hours,
2. chooses a date from a calendar that shows only dates with a free slot,
3. chooses a start time from the artist's free slots,
4. enters contact and event details and sends a booking request.

The artist offers one act, piano. The data model keeps a list of acts (the `acts` table, and `booking_acts` for the acts of each booking) with a single active act, `piano`, so another act could be added later through settings. The public site offers no choice of act: every booking from the website is for the offered act, which is the first active act in settings order.

The request holds the slot as `pending`. The artist accepts or declines in a private admin area. The artist's Google Calendar is the source of truth for when the artist is busy, and every request and gig is written to a dedicated "Gigs" calendar. After a gig, the client can leave a review, which is shown publicly once the artist approves it.

The site also has a page for the piano act, a photo and video gallery, and an "ask anyway" enquiry form for dates that show no free slot. In admin the artist can add gigs agreed by phone and block dates off. Clients can cancel or move a confirmed gig themselves up to 3 days before it (section 24).

There is one artist, one or more admin users (the addresses listed in `ADMIN_EMAIL`, for example the artist and a manager), and no client accounts. All admins have the same access.

## 2. Scope

### In scope

- Public site in Macedonian (`mk`, default) and English (`en`).
- Booking wizard with live availability.
- Booking requests with statuses, held slots, expiry.
- Google Calendar read (busy times) and write (pending and confirmed events).
- Admin area: requests, gigs, reviews, settings.
- Transactional emails to artist and client.
- Reviews: request email, submission form, moderation, public display.
- Social media links, stored in settings, shown on the reviews page and in the site footer.
- One scheduled job that runs hourly.
- Manual gigs: the artist adds a gig in admin (section 19).
- Blocked dates: the artist blocks time in admin (section 20).
- Gallery of photos and videos (section 21).
- Search visibility: the piano page, metadata, sitemap, structured data (section 22).
- Enquiries for dates that show no free slot (section 23).
- Client cancel and reschedule from the status page, within a deadline (section 24).

### Out of scope (do not build)

- Online payments, deposits, invoices, price quotes or price display logic.
- Contracts, e-signatures.
- Client accounts or logins.
- Song requests, chat, waitlists, recurring bookings.
- A choice of acts on the public site, and any act other than piano. A gig is one continuous timeslot for the offered act. Offering a second act to clients would be a change to this plan.
- Push notifications from Google Calendar (use polling with a short cache).
- A native mobile app. The site must be responsive instead.

## 3. Tech stack and project structure

| Layer | Choice |
| --- | --- |
| App | Next.js (App Router), TypeScript, strict mode |
| Styling | Tailwind CSS |
| Database | PostgreSQL on Supabase |
| Admin auth | Supabase Auth, email magic link, one or more allowed emails (`ADMIN_EMAIL`) |
| Calendar | Google Calendar API via `googleapis`, service account |
| Dates | Luxon. Never do timezone arithmetic by hand |
| i18n | `next-intl`, locales `mk` (default) and `en`, URL prefix `/mk` and `/en` |
| Email | Resend, behind one `sendEmail()` function so the provider can be swapped. Optional alternative: Gmail over SMTP with an app password when `GMAIL_USER` and `GMAIL_APP_PASSWORD` are set (owner's choice while there is no verified domain) |
| Validation | Zod on every API input |
| Tests | Vitest (unit and integration), Playwright (one end-to-end flow) |
| Hosting target | Netlify (the free plan permits commercial sites). Avoid features that only work on one host |
| Scheduler | The host's scheduled function, calling the cron route hourly |

### Suggested structure

```
app/
  [locale]/                 public pages (home, [actId], book, booking/[code], booking/[code]/manage, gallery, reviews, review/[token], privacy)
  sitemap.ts, robots.ts     search engine files
  admin/                    admin pages (login, requests, gigs, blocked dates, enquiries, gallery, reviews, settings)
  api/
    availability/route.ts
    bookings/route.ts
    bookings/[code]/route.ts
    reviews/route.ts
    enquiries/route.ts
    review/[token]/route.ts
    admin/...               authenticated routes
    cron/hourly/route.ts
lib/
  availability.ts           pure slot logic, no I/O
  calendar.ts               Google Calendar reads and writes
  db.ts                     server-only database client
  bookings.ts               create, accept, decline, cancel, change time
  reviews.ts
  enquiries.ts
  blocks.ts
  gallery.ts                uploads, storage, image processing
  seo.ts                    metadata and structured data helpers
  email.ts                  sendEmail() and templates
  time.ts                   Luxon helpers
  rate-limit.ts
messages/mk.json, messages/en.json
supabase/migrations/0001_init.sql
scripts/db/                 migrate.ts, setup.ts, status.ts (see Database automation)
tests/
```

### Environment variables

Commit a `.env.example` listing each of these with a comment.

| Name | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key (`sb_publishable_...`), used only for admin sign-in |
| `SUPABASE_SECRET_KEY` | Supabase secret key (`sb_secret_...`), server-only database access. It bypasses row level security |
| `DATABASE_URL` | Postgres connection string for the Supabase project (session pooler). Used only by the database scripts and the build, never by request-handling code or the browser |
| `TEST_DATABASE_URL` | Optional. A separate, disposable Postgres database for integration tests |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Service account identity |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | Service account key |
| `RESEND_API_KEY` | Email sending |
| `EMAIL_FROM` | Sender address on the artist's domain (with Gmail, only its display name is used) |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Optional. Both set: send every email through this Gmail account instead of Resend |
| `ADMIN_EMAIL` | The emails allowed into admin: one address, or several separated by commas. Each one also receives the artist's notifications |
| `APP_URL` | Public base URL, used in emails |
| `CRON_SECRET` | Shared secret for the cron route |

### Database automation

The owner does not run SQL by hand. Build these scripts in milestone 1, in `scripts/db/`, run with `tsx` and exposed as npm scripts. They connect with the `pg` package using `DATABASE_URL` over TLS.

**`npm run db:migrate`**

- Ensures a table `public.schema_migrations (filename text primary key, checksum text not null, applied_at timestamptz not null default now())` exists, with row level security enabled and no policies.
- Applies every `.sql` file in `supabase/migrations/` in file-name order that is not yet recorded, each in its own transaction, and records its file name and SHA-256 checksum.
- Baseline: if `schema_migrations` is empty but the table `public.settings` already exists, the schema was applied by hand. Record `0001_init.sql` as applied without running it.
- If a recorded file's checksum no longer matches the file, stop with an error naming the file. Applied migrations are never edited.
- Takes a Postgres advisory lock for the whole run so two runs cannot overlap.
- Running it again with nothing pending changes nothing and exits successfully.

**`npm run db:setup`**

Runs `db:migrate`, then, using the Supabase secret key:

1. Ensures a confirmed Supabase Auth user exists for each address in `ADMIN_EMAIL`. Creates any that are missing. Never prints the addresses (it refers to them by position, such as "admin user 2 of 2"). Never deletes users; if other users exist, prints a warning listing how many.
2. Ensures a public Storage bucket named `gallery` exists.
3. Verifies the seed data: one `settings` row, seven `bookable_hours` rows, and the act `piano`.
4. Prints a summary of what it created and what already existed, and reminds the owner of the one manual step: turning off "Allow new users to sign up" in the Supabase Authentication settings.

It is safe to run any number of times.

**`npm run db:status`** lists applied and pending migrations and changes nothing.

**Rules**

- New schema changes are new files named `NNNN_description.sql`. Never edit or delete an applied file.
- There is no reset or drop command for `DATABASE_URL`. No script may drop tables, truncate, or delete rows in bulk there.
- The production build command is `npm run db:migrate && next build`, so a deploy never runs new code against an old schema. Write migrations so the previous version of the code keeps working while the build finishes (add before you remove).
- Integration tests never connect to `DATABASE_URL`. They use `TEST_DATABASE_URL`, where the test runner may create and drop a fresh schema per run. If it is not set, try an in-process Postgres such as PGlite, provided it supports the `btree_gist` exclusion constraint; if neither is available, skip the integration tests with a clear message rather than touching the real database. Refuse to run if `TEST_DATABASE_URL` equals `DATABASE_URL`.
- The scripts print which host they are connecting to, never the password or the full connection string.

## 4. Settings and defaults

All of these are stored in the database and editable in admin settings.

| Setting | `[DEFAULT]` | Meaning |
| --- | --- | --- |
| Timezone | `Europe/Skopje` | All times are shown and entered in this zone and stored in UTC |
| Bookable hours | 10:00 to 02:00, every weekday | Per-weekday window in which a gig may start and end. `closes_at <= opens_at` means it runs past midnight |
| Slot step | 30 min | Spacing between offered start times |
| Gig length | 1 to 8 hours, 30 min steps | What the client may choose |
| Acts | Piano only | The `acts` table holds one active act, `piano` (names, descriptions, buffers, active flag). Website bookings are for the first active act in settings order |
| Setup buffer | Piano 30 min | Blocked before the gig. Stored per act; if a booking ever has more than one act, use the largest value among them |
| Teardown buffer | Piano 15 min | Blocked after the gig. Stored per act; if a booking ever has more than one act, use the largest value among them |
| Minimum notice | 48 hours | Earliest bookable start, measured from now |
| Booking horizon | 540 days | Latest bookable date |
| Pending expiry | 72 hours | Maximum time a request holds a slot unanswered |
| Hold cutoff | 24 hours before gig start | A hold never lasts past this point (fixed rule, not a setting) |
| Review link lifetime | 60 days after the gig | After this the review link stops working |
| Blocking calendars | empty list | Google calendar IDs whose busy events block slots |
| Gigs calendar | empty | Google calendar ID the app writes to |
| Social links | empty | Map of platform name to URL; platforms with no URL are not shown |
| Service area | empty | City or region used in page titles and descriptions (section 22) |
| Client change deadline | 3 days | A client may cancel or reschedule online while the gig is at least this many calendar days away (section 24). Owner's decision |
| Contact email | empty | Shown to clients and used as Reply-To on client emails. Should not be an `ADMIN_EMAIL` address |
| Contact phone | empty | Shown to clients where they are asked to get in touch |

## 5. Booking statuses

| From | To | Triggered by | Side effects |
| --- | --- | --- | --- |
| (new) | `pending` | Client submits request | Insert booking and acts in one transaction; create tentative calendar event; email client and artist |
| (new) | `accepted` | Artist adds a manual gig in admin (section 19) | Insert booking with `source = 'manual'`; create confirmed calendar event; email client only if requested |
| `pending` | `accepted` | Artist, in admin | Set `decided_at`; update calendar event to confirmed; email client |
| `pending` | `declined` | Artist, in admin | Set `decided_at`; delete calendar event; email client |
| `pending` | `expired` | Scheduled job, or lazily at booking time | Delete calendar event; email client |
| `pending` or `accepted` | `cancelled` | Artist, in admin (also allowed after the gig date) | Set `cancelled_by` (`artist`, or `client` when the artist ticks "At the client's request"); delete calendar event; email client |
| `pending` | `cancelled` | Client withdraws the request (section 24) | Set `cancelled_by = 'client'`; delete calendar event; email client and artist |
| `accepted` | `cancelled` | Client, up to the change deadline (section 24) | Set `cancelled_by = 'client'`; delete calendar event; email client and artist |
| `accepted` | `accepted`, new time | Client reschedules, up to the change deadline (section 24) | New start and end in one transaction; update calendar event; email client and artist |

`declined`, `expired` and `cancelled` are final. Only `pending` and `accepted` bookings block time.

Accept is refused unless the booking is `pending`, its `expires_at` is in the future, and its `starts_at` is in the future.

## 6. Availability

A start time is offered only if the gig fits inside the bookable hours for its date and the gig plus its setup and teardown buffers overlaps nothing busy.

### 6.1 Pure function

Implement in `lib/availability.ts` with no I/O:

```ts
getFreeSlots(input: {
  date: string;              // YYYY-MM-DD in the artist's timezone
  hours: number;             // gig length
  acts: ActId[];             // at least one
  settings: Settings;        // includes timezone, slot step, notice, horizon
  bookableHours: BookableHours[];
  actConfig: Act[];          // setup_min, teardown_min per act
  busy: { start: DateTime; end: DateTime }[];   // already merged, UTC
  now: DateTime;
}): { start: DateTime; end: DateTime }[]
```

Algorithm:

1. Take the bookable window for `date` in the artist's timezone. If the weekday is closed, return nothing. A gig that starts on `date` and ends after midnight belongs to `date`.
2. `setup` is the largest `setup_min` among the booking's acts (today only piano); `teardown` is the largest `teardown_min`.
3. Generate candidate starts every slot step from the window start up to the window end minus `hours`.
4. Keep a candidate when all of these hold:
   - the interval `[start - setup, start + hours + teardown)` overlaps no busy interval,
   - `start >= now + minimum notice`,
   - `start` is within the booking horizon.
5. Buffers may fall outside the bookable window. The gig itself may not.
6. Gig length is real elapsed time. On clock-change dates, skip local start times that do not exist; for a repeated hour use its first occurrence. Compute the displayed end time from the real end instant.

### 6.2 Building the busy list

`busy` is the union of:

- busy intervals from Google free/busy for every blocking calendar,
- events on the Gigs calendar that the app did not create (see 7.3),
- every row of `blocked_periods` (section 20),
- the `block_range` of every booking that is `accepted`, or `pending` with `expires_at` in the future.

Pending bookings whose `expires_at` has passed are treated as free even if the scheduled job has not yet marked them expired.

### 6.3 Caching

Cache calendar reads for 60 seconds, keyed by month. The final availability check inside booking creation, the check on Accept, and the check on Change time must bypass the cache.

## 7. Google Calendar

### 7.1 Access

- One Google Cloud project with the Calendar API enabled and one service account.
- The artist shares each calendar with the service account's email: "see free/busy" for blocking calendars, "make changes to events" for the Gigs calendar.
- No OAuth consent screen and no Google sign-in.
- Document these steps for the artist in `README.md`.

### 7.2 Reading

- Blocking calendars: use the free/busy query. Keep only time ranges.
- Only events marked Busy block. Tell the artist in the admin settings help text that all-day events are usually created as Free and must be set to Busy to block a date.
- Never send busy intervals, event titles or any calendar detail to the browser. The public API returns free start times only.

### 7.3 Writing

Every event the app creates carries a private extended property `bookingId` with the booking's id.

| When | Action on the Gigs calendar |
| --- | --- |
| Booking created | Create event, status tentative, title `PENDING · <acts> · <event type>`, from gig start to gig end |
| Accepted | Set status confirmed, remove `PENDING · ` from the title |
| Declined, cancelled or expired | Delete the event |
| Time changed | Update start and end |

Event location is the venue name and address. The description holds the client's name, phone, guest count, notes and a link to the booking in admin. Save the Google event id in `bookings.google_event_id`.

When reading the Gigs calendar for availability, list its events and ignore any that carry a `bookingId` property. Events the artist added by hand have no such property and do block.

### 7.4 Failures

- Calendar cannot be read: public pages show "Availability can't be loaded right now" and offer no slots. Never fall back to showing everything as free. Availability endpoints return 503.
- Read fails with a permission or not-found error: also email the artist (at most once per day) and show a banner in admin.
- Event write fails: keep the booking change, set `calendar_sync_failed = true`, show a warning in admin, retry from the scheduled job.
- The artist edits or deletes an app-created event directly in Google: do not sync the change back. The scheduled job flags the mismatch in admin.

## 8. API

All request and response bodies are JSON. All timestamps are ISO 8601 in UTC. Validate every input with Zod and return 400 with field errors on failure.

### 8.1 Public

**`GET /api/availability?month=YYYY-MM&hours=4&acts=piano`**

Returns which dates in the month have at least one free slot. One calendar query covers the whole month.

```json
{ "month": "2027-06", "dates": { "2027-06-01": true, "2027-06-02": false } }
```

**`GET /api/availability?date=YYYY-MM-DD&hours=4&acts=piano`**

```json
{ "date": "2027-06-12", "slots": [ { "start": "2027-06-12T18:00:00Z", "end": "2027-06-12T22:00:00Z", "label": "20:00 – 00:00" } ] }
```

`acts` names active acts only; the booking page sends the offered act (`piano`). Any other id, including an act that has been removed, gets 400.

Both: 400 on invalid input, 503 when the calendar cannot be read.

**`POST /api/bookings`**

```json
{
  "acts": ["piano"],
  "hours": 4,
  "start": "2027-06-12T18:00:00Z",
  "clientName": "…", "email": "…", "phone": "…",
  "eventType": "…", "venueName": "…", "venueAddress": "…",
  "guests": 180, "notes": "…",
  "locale": "mk",
  "consent": true,
  "website": ""
}
```

Processing, in order:

1. Reject if the honeypot field `website` is not empty (respond 201 with a fake success so bots learn nothing).
2. Apply the rate limit (5 requests per IP per hour `[DEFAULT]`); 429 when exceeded.
3. Recompute availability for that date with fresh, uncached calendar data. If `start` is not among the free slots, return 409 `{ "error": "slot_taken" }`.
4. In one database transaction: mark lapsed pending bookings as expired; insert the booking with `block_range = [start - setup, end + teardown)` and `expires_at = min(now + pending expiry, start - 24h)`; insert its `booking_acts` rows.
5. If the insert fails with SQLSTATE `23P01` (overlap): when the clashing booking has the same email, start and end and is less than 2 minutes old, return that booking as a success; otherwise return 409 `slot_taken`.
6. Create the calendar event and send both emails. Failures here do not fail the request.

Response 201:

```json
{ "code": "K7M2Q9XWTA", "statusUrl": "/mk/booking/K7M2Q9XWTA" }
```

`code` is 10 characters from an unambiguous alphabet, generated with a cryptographic random source.

**`GET /api/bookings/[code]`** returns the public summary: status, acts, start, end, event type, venue name, the email address used, and the artist's message if any. 404 for unknown codes.

Client cancel and reschedule (section 24): `POST /api/bookings/[code]/manage-link`, `GET /api/bookings/[code]/manage`, `GET /api/bookings/[code]/reschedule-availability`, `POST /api/bookings/[code]/cancel` and `POST /api/bookings/[code]/reschedule`.

**`GET /api/reviews`** returns `{ "stats": { "count", "average" }, "reviews": [...] }` from the `review_stats` and `published_reviews` views.

**`GET /api/review/[token]`** returns the gig summary and a display-name suggestion when the token is valid, unused and unexpired; otherwise 404.

**`POST /api/review/[token]`** with `{ "rating": 5, "body": "…", "displayName": "…" }` saves the review as `pending`. Rate limited like bookings. 409 if a review already exists for the booking.

**`POST /api/enquiries`**

```json
{
  "desiredDate": "2027-06-12",
  "acts": ["piano"], "hours": 4, "preferredStart": "20:00",
  "clientName": "…", "email": "…", "phone": "…", "message": "…",
  "locale": "mk", "consent": true, "website": ""
}
```

`acts`, `hours`, `preferredStart`, `phone` and `message` are optional; `acts`, when given, must name active acts (400 otherwise), as for bookings. Same honeypot and rate limit as bookings. Stores a row in `enquiries` with status `new`, emails the artist and the client, and returns 201 `{ "ok": true }`. It never creates a booking or a calendar event (section 23).

### 8.2 Admin

Every `/api/admin/*` route and every `/admin/*` page checks for a Supabase session whose email equals one of the `ADMIN_EMAIL` addresses, on the server. Anything else gets 401 or a redirect to the login page.

`ADMIN_EMAIL` holds one address or several separated by commas. Split it on commas, trim and lowercase each address, drop empty entries and duplicates, and keep the order. An empty value lets nobody in. All admins have the same access. Notifications for the artist (new requests, enquiries, reviews, client cancellations and changes, calendar access lost) go to **every** address, as a separate email to each, so one address the provider refuses does not stop the others and no admin sees another's address.

Admin sign-in rules:

1. `ADMIN_EMAIL` is read only from the server environment. None of its addresses ever appears in client code, page output, API responses or the database.
2. Compare emails after trimming whitespace and lowercasing both sides.
3. The login form posts to `POST /api/admin/login` with `{ "email" }`. The server requests a magic link from Supabase only when the email matches one of the `ADMIN_EMAIL` addresses, and sends it to that address. For any other email it sends nothing.
4. The response is identical in both cases: 200 with the same body, and the page shows the same neutral message ("If this address has access, a sign-in link is on its way"). Do not reveal whether the email matched.
5. Rate limit the login route: 5 requests per IP per 15 minutes `[DEFAULT]`, and at most one link per minute to each admin address (counted per address, so one admin never holds back another's link). Return the same neutral response when limited.
6. `npm run db:setup` creates the admin users, one per `ADMIN_EMAIL` address; after adding an address, run it again. Request magic links with user creation switched off (`shouldCreateUser: false`), so the login flow can never create a user. The owner also disables public sign-ups in the Supabase Auth settings; document that step in `README.md`. No other users should ever exist.
7. The per-request session check stays in place regardless: a valid session for an email not in `ADMIN_EMAIL` is refused. Removing an address from `ADMIN_EMAIL` ends that admin's access on their next request.
8. Sign out is available in the admin sidebar. Sessions expire after 7 days `[DEFAULT]`.

| Route | Purpose |
| --- | --- |
| `GET /api/admin/bookings?status=…` | List bookings |
| `POST /api/admin/bookings/[id]/accept` | Body `{ "message"?, "force"? }`. Reads calendars fresh. If anything overlaps the booking's `block_range` and `force` is not true, returns 409 `{ "error": "calendar_conflict", "conflicts": [{ "start", "end" }] }` |
| `POST /api/admin/bookings/[id]/decline` | Body `{ "message"? }` |
| `POST /api/admin/bookings/[id]/cancel` | Body `{ "message"?, "clientRequested"? }`. Allowed after the gig date. `clientRequested` sets `cancelled_by = 'client'` and the client wording in the email |
| `POST /api/admin/bookings/[id]/change-time` | Body `{ "start", "hours" }`. One transaction: check availability ignoring this booking, update `starts_at`, `ends_at`, `block_range`. Then update the calendar event and email the client. 409 if not free; booking unchanged |
| `GET /api/admin/reviews`, `POST /api/admin/reviews/[id]/approve`, `/hide`, `/reply` | Review moderation |
| `GET`, `PUT /api/admin/settings` | Settings, bookable hours, acts, social links |
| `POST /api/admin/bookings` | Create a manual gig (section 19). Booking fields plus `force?` and `sendConfirmation?`; email, phone and address optional. 409 `slot_taken` on a booking clash; 409 `calendar_conflict` on a calendar or blocked-period clash unless `force` |
| `GET`, `POST /api/admin/blocks`; `PUT`, `DELETE /api/admin/blocks/[id]` | Blocked dates (section 20) |
| `GET /api/admin/enquiries`; `POST /api/admin/enquiries/[id]/status` | List enquiries; set `answered` or `closed` |
| `GET`, `POST /api/admin/gallery`; `PUT`, `DELETE /api/admin/gallery/[id]`; `POST /api/admin/gallery/upload` | Gallery management (section 21) |

### 8.3 Scheduled

**`POST /api/cron/hourly`**, authorised by the `CRON_SECRET` header. Tasks are listed in section 12.

On Netlify, trigger it from a scheduled function in `netlify/functions/` with `schedule: "@hourly"` that sends this request to `APP_URL`. Netlify scheduled functions run only on the published production deploy, cannot be called by URL, and have a 30-second limit, so the function should send the request and return; the route does the work. Keep the route callable on its own so it can be tested locally and moved to another scheduler.

## 9. Screens

All public pages exist under `/mk` and `/en`. Every visible string comes from the message files. Layouts are responsive: multi-column on desktop, stacked on phones.

### 9.1 Public

| Page | Route | Contents |
| --- | --- | --- |
| Home | `/[locale]` | Top bar (artist name, links to the piano page, Gallery and Reviews, MK/EN switch, "Check availability" button). Hero: small label "NOW BOOKING <year>", headline "Live piano for your event.", one paragraph, primary button "Check availability", secondary button "Hear the piano", media area for a hero video. One card for the piano act (icon, name, description, links to the piano page and to the Book page). A few gallery items. Newest approved reviews. Footer with social links |
| Book | `/[locale]/book` | Heading and one-line explanation, then three panels side by side and a summary bar (below) |
| Booking status | `/[locale]/booking/[code]` | Heading by status ("Request sent" when pending), explanation, a ticket-style card: code, status pill, act, date, time and length, event type, venue. Shows the email used and a line asking the client to get in touch if it is wrong. While the client may still change the booking online, a "Cancel or change" button and the last day for it (section 24); after the deadline, the contact email and phone |
| Manage booking | `/[locale]/booking/[code]/manage?token=...` | Opened only from the emailed link (section 24). Ticket card, the last day for changes, "Change date or time" (the Book page's date and time panels with the length fixed, then "from / to" and Confirm) and "Cancel the gig" ("Withdraw the request" while pending) with an optional reason and a confirm dialog. A friendly message and "Send a new link" for an invalid or used link. `noindex` |
| Reviews | `/[locale]/reviews` | Heading, average rating with stars and count, review cards (stars, text, display name, event type, act, month of gig, artist reply if any), social links strip |
| Leave a review | `/[locale]/review/[token]` | Gig summary, star rating input, text area (1,000 characters), display name, submit. Friendly message for invalid or used links |
| Piano page | `/[locale]/piano` (`/mk/piano`, `/en/piano`) | Heading, description, gallery items marked with the piano act, reviews of piano gigs, button to the Book page (section 22). Any other act address is "not found" |
| Gallery | `/[locale]/gallery` | Grid of photos and videos with filters by event type, lightbox (section 21) |
| Privacy | `/[locale]/privacy` | What is stored, why, and for how long |

### 9.2 Book page detail

There is no choice of act: the wizard starts with the length, and every request is for the offered act (section 1). The Book page takes no query parameters.

Panel 1, "Length":
- A stepper for hours with minus and plus buttons, showing the allowed range.

Panel 2, "Date":
- Month calendar with previous and next buttons, Monday first.
- Dates with at least one free slot for the current length are selectable and outlined in the accent colour. All others are muted, struck through and not focusable.
- Changing the length refetches the month.
- Under the calendar, a link "Is your date not free? Ask anyway" opens the enquiry form (section 23), carrying over the length and date already chosen. Show the same link when availability cannot be loaded.

Panel 3, "Start time":
- The chosen date as a heading, then one button per free slot showing the full range, for example `20:00 – 00:00`.
- A note that every time already allows for setup and pack-down.

Summary bar: the current selection in one line (length, date, time range) and a "Continue to your details" button, enabled only when a date and a start time are chosen.

Details step (same page, after Continue): name, email, phone, event type, venue name, venue address, guest count (optional), notes (optional), consent checkbox, submit. Disable the submit button while sending. On 409, show "That time was just taken" and reload the slots. On success, go to the status page.

### 9.3 Admin

| Screen | Route | Contents |
| --- | --- | --- |
| Login | `/admin/login` | Email field and a submit button. Always shows the same neutral message after submitting (section 8.2). A link is sent only to an `ADMIN_EMAIL` address, the one typed |
| Requests | `/admin` | Sidebar (Requests with count, Gigs, Blocked dates, Enquiries with count of new, Gallery, Reviews, Settings, calendar connection status). Pending requests first. Each card: event type and acts, status pill with time until expiry, date and time, client name, phone, venue, guests, notes, and Decline, Accept buttons with an optional message. Calendar conflict warning dialog on Accept |
| Gigs | `/admin/gigs` | Upcoming and past accepted gigs in a table: date, time, acts, event, calendar sync state. Actions: Add gig (section 19), Change time, Cancel. Manual gigs are labelled as such. Sync warnings |
| Reviews | `/admin/reviews` | Pending reviews with Approve and Hide. Published reviews with an optional public reply |
| Settings | `/admin/settings` | Everything in section 4, per-weekday hours, acts (names, descriptions, buffers, active), calendar IDs, social links, service area |
| Blocked dates | `/admin/blocks` | Upcoming blocked periods; add, edit, delete (section 20) |
| Enquiries | `/admin/enquiries` | Newest first; Mark answered, Close, Create gig (section 23) |
| Gallery | `/admin/gallery` | Upload photos, add video links, captions, act, event type, order, publish or unpublish, delete (section 21) |

## 10. Emails

Send in the booking's `locale`. Artist emails are in Macedonian and go to every `ADMIN_EMAIL` address, one email each, each with its own idempotency key. Client emails carry the contact email from settings as Reply-To when it is set. Each email is a small template with a plain-text version.

| To | When | Contents |
| --- | --- | --- |
| Artist | New request | Summary and a link to the request in admin. The link opens admin, which requires login; it never performs an action by itself |
| Artist | New review | Rating, text, link to admin reviews |
| Artist | Calendar access lost | What failed and how to re-share the calendar. At most once per day |
| Client | Request received | Summary, status page link, when to expect an answer |
| Client | Accepted | Summary, artist's message, calendar file (`.ics`) is optional and not required for version 1 |
| Client | Declined | Artist's message if any |
| Client | Expired | The request lapsed; link to book again |
| Client | Cancelled | Artist's message if any. When the client cancelled (themselves, or the artist ticked "At the client's request"), says it was cancelled at their request |
| Client | Time changed | Old and new time |
| Client | Review request | Private review link |
| Artist | New enquiry | Details and a link to admin enquiries |
| Client | Enquiry received | States clearly that this is a question, not a booking, and that the artist will reply directly |
| Client | Manual gig confirmation | Only when the artist ticks the box and the gig has an email |
| Client | Change link | The one-time link to the manage page (section 24), valid 60 minutes; ignore it if you did not ask |
| Client | Time changed by you | Old and new time, and the last day for further changes |
| Artist | Client cancelled or withdrew | Booking summary, the client's reason if any, link to admin |
| Artist | Client changed the time | Old and new time, link to admin |

## 11. Reviews

1. The scheduled job finds bookings with status `accepted`, `ends_at` at least 24 hours in the past, and `review_requested_at` null. For each it generates a random token (32 bytes, base64url), stores its SHA-256 hash in `review_token_hash`, sets `review_requested_at`, and emails the link to the client.
2. The link is valid while the hash matches, no review exists for the booking, and now is within the review link lifetime after `ends_at`.
3. The client submits rating (1 to 5), text (up to 1,000 characters) and display name (prefilled with first name and last initial, editable). The review is saved as `pending`.
4. The artist approves or hides it and may add a public reply. The artist cannot change the rating, text or display name; the database enforces this with a trigger.
5. Approved reviews appear on the reviews page and the newest few on the home page. The average and count use approved reviews only.
6. Bookings that were declined, cancelled or expired never receive a review request.
7. Show only the display name publicly. Never show a client's email, phone or venue address. Render review text as plain text.
8. Manual gigs (section 19) get a review request only when they have an email address.

## 12. Scheduled job (hourly)

1. Mark `pending` bookings with `expires_at <= now` as `expired`; delete their calendar events; email the clients.
2. Retry calendar writes for bookings with `calendar_sync_failed = true`.
3. Compare app-created events on the Gigs calendar with their bookings; flag mismatches in admin.
4. Send review requests (section 11, step 1).
5. Delete the rows of declined, expired and cancelled bookings whose gig date is more than 12 months in the past `[DEFAULT]`. Accepted bookings are kept.
6. Delete closed enquiries older than 12 months `[DEFAULT]`.

Each task must be safe to run twice.

## 13. Edge cases

Each rule is required behaviour and each has a required test.

| # | Case | Rule | Test |
| --- | --- | --- | --- |
| 1 | A hold lapsed but the job has not run | Availability treats lapsed pending bookings as free; booking creation expires them first | With a lapsed pending row and no job run, a new request for the same slot succeeds |
| 2 | A hold would outlive the gig | `expires_at = min(now + pending expiry, start - 24h)`; Accept refused when lapsed or in the past | A request 50 hours before the gig expires 24 hours before it; accepting a lapsed request errors |
| 3 | A calendar event failed to delete | Ignore app-created events when reading the Gigs calendar | A declined booking whose event remains leaves the slot free; a hand-made event blocks |
| 4 | Calendar changed after the request | Fresh read on Accept; warn on overlap; allow "Accept anyway" | An event added after the request triggers the warning |
| 5 | An accepted gig did not happen | Cancel allowed after the date; review requests only for accepted bookings, 24 hours after the end | A gig cancelled the next morning gets no review request |
| 6 | Gig crosses a clock change | Elapsed-time length; real end label; skip non-existent starts; first occurrence of a repeated hour | Correct labels across 03:00 on 2027-03-28 and 2027-10-31 |
| 7 | Confirmed booking needs a new time | Change time in admin, atomic, ignoring itself | Moving to a free time works; moving onto another booking fails and changes nothing |
| 8 | Same request submitted twice | Disable submit while sending; treat an identical clash under 2 minutes old as success | A repeated identical request returns the first booking's code |
| 9 | Stale availability at booking | Final check bypasses the cache | An event added seconds before submit blocks the booking |
| 10 | Mistyped email | Status page shows the email used and how to correct it; phone is required | Status page shows the submitted email |
| 11 | Calendar access lost | Email the artist at most daily; admin banner; public "can't load" message | A revoked share yields one email and the banner |
| 12 | Two clients submit the same slot at once | The database exclusion constraint lets one insert succeed; the other gets 409 | Two concurrent requests give one 201 and one 409 |
| 13 | A manual gig overlaps an existing booking | The database constraint refuses it; admin names the clashing booking; there is no override | Creating a manual gig over an accepted booking returns 409 `slot_taken` |
| 14 | A manual gig duplicates an event the artist already typed into Google | Fresh calendar read; warn on overlap; allow "Add anyway" | Without `force` the request returns `calendar_conflict`; with `force` it succeeds |
| 15 | A blocked period is created over an existing booking | Allowed, with a warning listing the bookings; the bookings are unchanged | The booking keeps its status; no new slots are offered inside the period |
| 16 | A blocked whole day and a gig crossing midnight | Whole days run from local midnight to the next local midnight in the artist's timezone; any overlap blocks | A 22:00 to 02:00 gig the evening before a blocked day is not offered |
| 17 | An enquiry is mistaken for a booking | It holds no slot, creates no calendar event and has no status page; screen and email say so | After an enquiry, availability for that date is unchanged and no booking row exists |
| 18 | A gallery upload fails halfway | Store the file first, then insert the row; if the insert fails, delete the file. Deleting an item removes the row, then the file | A failed insert leaves no file behind |
| 19 | A client tries to change a gig too late | Compare local calendar dates in the artist's timezone; refuse with 409 `too_late` and show the contact details | For a gig on 2027-01-20, cancelling works at 23:59 on 2027-01-17 local time and is refused at 00:00 on 2027-01-18 |
| 20 | The new time is taken while the client chooses | Fresh calendar read and the exclusion constraint inside the reschedule; 409 `slot_taken`, nothing changes | A busy event or booking added before Confirm makes the reschedule fail and the gig keeps its time |
| 21 | A reschedule overlaps the gig's own current time | The booking ignores itself when checking the new time | Moving a gig one hour later the same evening works |
| 22 | The status link reaches someone else | Actions need the one-time link sent to the booking's email; opening it changes nothing; it expires after 60 minutes and after a successful action | Cancel with no token, an expired token or a used token is refused and changes nothing |
| 23 | The artist acts while the client's manage page is open | Status, start and deadline are re-checked inside the transaction; 409 `not_changeable` | After the artist cancels, the client's reschedule is refused |
| 24 | The deadline falls near a clock change | Days are local calendar dates, not 24-hour blocks | The deadline for a gig on 2027-03-31 is the whole of 2027-03-28 local time |
| 25 | A booking without an email | No online change; the status page shows the contact details | A manual gig without an email shows no "Cancel or change" button and the manage-link request sends nothing |

## 14. Security and privacy

- The Supabase secret key and the Google key are used on the server only and never reach the browser. Use Supabase's publishable and secret keys, not the legacy `anon` and `service_role` keys, which Supabase is retiring.
- Row level security is enabled on every table with no policies. All data access goes through server code.
- `DATABASE_URL` grants full access to the database. Use it only in the database scripts and at build time. Never read it in request-handling code, never expose it to the browser, and never print it.
- Admin routes verify the session email against the `ADMIN_EMAIL` addresses on the server for every request. Sign-in follows the rules in section 8.2: no link for other addresses, an identical response either way, a rate limit, and public sign-ups disabled.
- Rate limit `POST /api/bookings` and `POST /api/review/[token]` per IP. Add the honeypot field to both forms.
- Booking codes and review tokens come from a cryptographic random source. Store only the hash of review tokens.
- Escape all user-supplied text on output. Never render it as HTML.
- The booking form has a consent checkbox linking to a short privacy notice page stating what is stored and for how long.
- Do not log full request bodies containing personal data.
- Gallery uploads are admin-only. Check the file type from its content, not its name; enforce the size limit; store under a random file name; strip metadata, including location, before saving.
- The `gallery` storage bucket is public for reading only. Writes and deletes happen on the server with the secret key.
- Video links must be `https` and on the allowed host list. Embed them with the privacy-friendly domain where one exists, and only after the visitor clicks play.
- The enquiry form has the same honeypot, rate limit and consent checkbox as the booking form.

## 15. Design

Name: "After Hours". A dark, warm jazz-bar feel with one amber accent that always marks the next action.

| Role | Hex |
| --- | --- |
| Background | `#0E0D12` |
| Surface (cards, panels) | `#1A1820` |
| Divider | `#2A2732` |
| Text | `#F3EDE2` |
| Secondary text | `#C9C3CF` |
| Muted text, unavailable items | `#8C8794` |
| Accent (buttons, free dates, selection) | `#F2A93B` |
| Secondary accent, sparingly (errors and warnings) | `#E0457B` |

- Type: Playfair Display for headings and large numbers, Inter for body and controls. Both must render Macedonian Cyrillic; verify that ѓ, ќ, ѕ, љ, њ and џ display correctly, and substitute a font that covers them if not.
- Primary button: accent background, background-colour text, 12 px radius, at least 48 px tall.
- Free date or slot: accent outline. Selected: accent fill with dark text. Unavailable: muted, struck through, not focusable.
- Small uppercase labels with wide letter spacing for section markers.
- Cards have 16 px radius and no shadows or gradients.
- Accessibility: full keyboard use of the calendar and slot buttons, visible focus, text contrast at least 4.5:1, no information carried by colour alone, tap targets at least 44 px, reduced-motion respected, real `button`, `a` and `label` elements.
- Social links are plain text links with a generic external-link icon. Do not use platform logos.

## 16. Required tests

Unit tests for `getFreeSlots`:

- Empty day returns every step in the window; fully busy day returns none.
- A busy event in the middle splits the day; buffers shrink the free starts on both sides.
- Larger setup and teardown buffers remove more starts than smaller ones in the same gap (the piano act with its buffers changed).
- A gig crossing midnight is offered on its start date and blocks the early hours of the next date.
- A pending booking blocks; a declined, cancelled, expired or lapsed-pending one does not.
- Minimum notice and booking horizon are enforced.
- A closed weekday returns nothing.
- Clock-change dates (edge case 6).

Integration tests (against a real PostgreSQL database): edge cases 1, 2, 3, 5, 7, 8, 9, 12, 20, 23, and review rules (one per booking, immutable client fields, token validity).

Integration tests run against the test database described in section 3, never against `DATABASE_URL`. Also test the migration runner: it applies pending files in order, is a no-op when run twice, baselines a hand-applied schema, and stops on a changed checksum.

Admin access tests: a login request for a non-admin email sends no email and returns the same response as one for an admin email; the email comparison ignores case and surrounding spaces; with two addresses in `ADMIN_EMAIL`, each can sign in and gets the link at its own address, the one-link-per-minute limit is counted per address, a session of either is accepted, and the whole list is not itself accepted as an address; notifications go to each address, one email each with its own idempotency key, and an address the provider refuses does not stop the others; every admin route returns 401 without a session and with a session for another email; the login rate limit triggers.

Feature tests: the piano-only scope (the page address of the removed act returns 404 in both languages, the sitemap lists `/piano` as the only act page, and the availability, booking and enquiry APIs refuse the removed act's id with 400); edge cases 13 to 18; a blocked whole day converts correctly on clock-change dates; a manual gig without an email gets no review request and sends no client emails; the enquiry rate limit triggers; uploads of the wrong type or over the size limit are refused; the sitemap lists public pages in both locales and no private route; status, review and admin pages carry `noindex`; every public page has a unique title and description in each locale; client cancel and reschedule (edge cases 19 to 25, a reschedule frees the old time and blocks the new one, a withdrawn or cancelled booking frees its time, `booking_changes` rows for client and artist changes, the client and artist emails, Reply-To on client emails, and the manage-link rate limit).

End-to-end (Playwright): a client completes a booking at phone width and at desktop width; the artist accepts it; the status page shows "accepted". The client then asks for the change link, opens it from the email, moves the gig to another free time, and cancels it; the status page and the Gigs calendar follow each step.

## 17. Milestones

| # | Milestone | Done when |
| --- | --- | --- |
| 1 | Scaffold: project, Tailwind, both locales, database scripts, schema applied, seed data | The app runs locally and `/mk` and `/en` render. `npm run db:setup` succeeds against the owner's Supabase project, reports nine tables, the admin users and the `gallery` bucket, and changes nothing when run a second time |
| 2 | Availability function and unit tests | All unit tests in section 16 pass |
| 3 | Calendar read and availability endpoints | An event created in the artist's Google Calendar removes the matching slots within 60 seconds |
| 4 | Booking wizard UI on real endpoints | A request can be completed at phone and desktop widths; the month view marks only dates with a free slot |
| 5 | Booking creation: validation, constraint handling, calendar event, emails | Edge case 12 passes; the pending event appears on the Gigs calendar |
| 6 | Admin: login, requests, gigs, change time, settings | Accept confirms the calendar event; Decline deletes it and the slot is offered again; the admin access tests pass |
| 7 | Scheduled job, home page, status page, privacy page, accessibility pass | Tasks 1 to 3 and 5 of section 12 work and are safe to run twice |
| 8 | Reviews: request email, form, moderation, reviews page, home page excerpt, social links | A review can be sent once, only from a valid link for a past accepted gig, and shows only after approval |
| 9 | Manual gigs and blocked dates | A manual gig blocks its slot publicly and appears on the Gigs calendar; a blocked period removes its dates from the public calendar; edge cases 13 to 16 pass |
| 10 | Enquiries | An enquiry for a full date reaches admin, emails both sides, holds no slot, and can be turned into a manual gig |
| 11 | Gallery | Upload, video link, publish, filters and lightbox work; wrong-type and oversized uploads are refused |
| 12 | Act pages and search visibility | Unique titles and descriptions in both languages; sitemap and robots are served; private pages are `noindex`; structured data validates |
| 13 | Client cancel and reschedule (section 24) | Edge cases 19 to 25 pass; a client moves and then cancels an accepted gig through the emailed link, and the Gigs calendar follows each step |
| 14 | Hardening and deployment | Every edge-case test passes; the end-to-end test passes against the deployed site; `README.md` covers setup, Google steps and deployment |

## 18. Open decisions

Use the defaults in this document and list these in `README.md` as awaiting the artist's confirmation.

- Bookable hours for each weekday.
- Setup and teardown minutes for the piano.
- Shortest and longest gig, and 30 or 60 minute length steps.
- Minimum notice and booking horizon.
- Whether a pending request holds the slot (default: yes).
- Which Google calendars block availability, and the Gigs calendar.
- Reviews: approve each one before it shows (default), or publish automatically.
- Which social platforms to link.
- Domain name and the address emails are sent from.
- Hosting plan for the database (free to start; paid plan removes inactivity pausing).
- Service area named in page titles (city or region).
- Event types used as gallery filters.
- Allowed video hosts (default: YouTube and Vimeo) and the upload size limit (default: 8 MB).
- Whether a client may withdraw a pending request at any time (default: yes), and how long the emailed change link works (default: 60 minutes). The 3-day change deadline is the owner's decision.
- The contact email and phone shown to clients.

## 19. Manual gigs

Purpose: the artist records a gig agreed by phone or in person, so it blocks time, appears on the calendar and can receive a review request.

- Entry point: admin, Gigs, "Add gig".
- Fields: act (at least one; preselected while only one act is active, as now with piano), date, start time, length, client name, event type, venue name (all required); venue address, email, phone, guests, notes (optional); language for emails; checkbox "Email a confirmation to the client", enabled only when an email is entered.
- Stored as a booking with `source = 'manual'`, `status = 'accepted'`, `decided_at = now` and `expires_at = now` (unused for accepted bookings).
- Not subject to bookable hours, minimum notice, booking horizon or the slot step. Any start minute is allowed. Past dates are allowed, to record a gig that already happened.
- `block_range` uses the act's setup and teardown buffers, exactly as for website bookings.
- It must not overlap another pending or accepted booking. The database refuses it; show which booking clashes. There is no override.
- Read the calendars fresh. If the gig overlaps a busy calendar event or a blocked period, show a warning with "Add anyway". This is the normal case when the artist already typed the gig into Google by hand; the warning suggests deleting that hand-made event, because the app creates its own.
- Create a confirmed calendar event with the `bookingId` tag, unless the gig has already ended.
- The booking code and status page work as usual.
- Client emails (confirmation, time changed, cancelled, review request) are sent only when the gig has an email, and the confirmation only when the box is ticked.

## 20. Blocked dates

Purpose: the artist blocks time off without opening Google Calendar.

- Entry point: admin, "Blocked dates". Lists current and upcoming blocks.
- Add a block: from date, to date, a "whole days" toggle (on by default) or start and end times, and a private note.
- Whole days run from local midnight of the first day to local midnight after the last day, in the artist's timezone.
- Stored in `blocked_periods`. Every block counts as busy in availability (section 6.2). Clear the availability cache when a block is added, changed or deleted.
- Never shown publicly. Visitors simply see those dates and times as unavailable.
- A block may overlap existing pending or accepted bookings. Show a warning that lists them; the bookings are not changed.
- Blocks can be edited and deleted. They are not written to Google Calendar.

## 21. Gallery

Purpose: show photos and videos from past gigs.

Public:

- `/[locale]/gallery`: a responsive grid ordered by `sort_order`, then newest first. Filter chips for event type, showing only values that exist among published items. There is no act filter.
- The home page shows the first 6 published items. The piano page shows items whose `act_id` is `piano`.
- Clicking an item opens a lightbox with keyboard support (Escape closes, arrow keys move) and a focus trap.

Photos:

- Uploaded in admin. Accept JPEG, PNG and WebP up to 8 MB `[DEFAULT]`.
- On the server: verify the type from the file content, strip metadata, resize so the longest side is at most 2000 px, store in the public Supabase Storage bucket `gallery` under a random name, and save `image_path`, `image_width` and `image_height`.
- Display with responsive sizes, lazy loading and reserved space so the page does not jump.

Videos:

- Links only, no video uploads. Allowed hosts: YouTube and Vimeo `[DEFAULT]`.
- Show a poster image (the optional `image_path`, else a neutral placeholder) with a play button. Load the embed only after a click, using the privacy-friendly embed domain where the host offers one.

Admin, Gallery:

- Upload photos, add video links, edit captions in both languages, set act and event type, reorder, publish or unpublish, delete (which also deletes the stored file).
- The caption is also the image's alt text. A photo cannot be published without a caption in both languages.
- Help text: publish only photos the artist has the right to use, and ask before posting recognisable guests.

Setup: `npm run db:setup` creates the public `gallery` bucket.

## 22. Search visibility

Purpose: people searching for a pianist in the artist's area can find the site, and shared links look good.

- Render every public page on the server so its content is in the HTML. Regenerate pages when their content changes.
- Piano page: `/[locale]/piano`, while the piano act is active, with a heading, description, gallery items for the act, reviews of gigs that included it, and a button to `/[locale]/book`. It is the only act page; any other act address is a real 404 and is not in the sitemap.
- Metadata: every public page has a unique title (about 60 characters) and description (about 155 characters) per locale, kept in the message files and using the artist's name and the service area from settings. Example title pattern: `Live piano for weddings and events in [SERVICE AREA] | [YOUR NAME]`.
- Language signals: correct `lang` on `<html>`, a canonical URL, and `hreflang` alternates for `mk`, `en` and `x-default`.
- `sitemap.xml` lists the public pages in both locales. `robots.txt` allows them and disallows `/admin`, `/api`, booking status pages (with their manage pages) and review-link pages. Those private pages also carry `noindex`.
- Sharing: Open Graph and Twitter card tags on every public page, with a default 1200 by 630 share image the artist can replace. The piano page may have its own.
- Structured data: JSON-LD on the home page describing the artist as a `Person` or `MusicGroup`, with name, URL, area served and `sameAs` set to the social links. Do not add rating or review markup.
- Page quality: one `h1` per page, descriptive link text, alt text on images, explicit image sizes, lazy-loaded media.
- `README.md` lists the artist's own steps: verify the site in Google Search Console, submit the sitemap, and create a Google Business Profile.

## 23. Enquiries for unavailable dates

Purpose: a client whose date shows no free slot can still ask, instead of leaving.

- Entry points: the link under the calendar on the Book page, and the same link in the "availability can't be loaded" state.
- Form: desired date (any future date within the booking horizon), name and email (required); length, preferred start time, phone and message (optional); consent checkbox; honeypot. Length and date are prefilled from the wizard. There is no act field: the enquiry is stored with the offered act.
- `POST /api/enquiries` (section 8.1) stores the enquiry with status `new`.
- An enquiry never holds a slot, never creates a calendar event and has no public status page. The confirmation screen and the acknowledgement email say plainly that it is a question and not a booking.
- Emails: the artist gets the details; the client gets an acknowledgement.
- Admin, Enquiries: newest first, with the number of new ones in the sidebar. Actions: Mark answered, Close, and Create gig. Create gig opens the Add gig form (section 19) prefilled from the enquiry; saving it sets `enquiries.booking_id` and marks the enquiry answered.
- The artist replies by their own email or phone. The app does not send replies.

## 24. Client cancel and reschedule

Purpose: a client can cancel or move their own gig without phoning, within rules the owner set on 2026-12-02. A change that passes the rules takes effect immediately; the artist is told by email and does not approve it.

Rules:

1. **Deadline.** A client may cancel or reschedule an accepted gig online only while the gig's start date is at least `client_change_days` (default 3) calendar days after today, both dates in the artist's timezone. For a gig on 20 January the last day is 17 January, until 23:59 local time. A gig that crosses midnight counts by its start date. Pages and emails show the last day as a date.
2. **Reschedule.** The new start must meet the same deadline: its local date is at least `client_change_days` days after today. The artist must be free at the new time: it must be one of the starts that `getFreeSlots` returns for the booking's length and acts, with the booking itself ignored, using a fresh calendar read (no cache) and all the usual rules (bookable hours, buffers, minimum notice, horizon, blocked periods, other bookings). Only the date and start time change; length, acts and the other details stay. A client who wants a different length contacts the artist.
3. **Cancel.** No availability check. The status becomes `cancelled` with `cancelled_by = 'client'`.
4. **Pending requests** `[DEFAULT]`. The client may withdraw a pending request at any time before the artist decides; no deadline applies, because nothing was confirmed. A pending request cannot be rescheduled online: withdraw it and book again.
5. **Who can act.** Bookings with an email, from the website or manual. A booking without an email has no online option. Declined, expired, cancelled and past bookings have none.
6. **Proof that it is the client.** The status link is often forwarded (to a venue or a planner), so it alone allows nothing. "Cancel or change" on the status page emails a one-time link to the booking's address. The link opens the manage page; opening it never performs an action, because mail scanners open links. Each action needs the token and an explicit confirm click. The token is 32 random bytes, stored as a SHA-256 hash, valid for 60 minutes `[DEFAULT]`, replaced when a new link is sent and void after a successful action. At most one link per booking per 5 minutes and 10 per IP per hour `[DEFAULT]`; when limited, the response is the same.
7. **Atomic.** Cancel and reschedule run in one database transaction that locks the booking row and re-checks the status and the deadline inside it. A reschedule relies on the exclusion constraint for clashes (edge case 12). The calendar event is updated (reschedule) or deleted (cancel) after the commit; on failure set `calendar_sync_failed`, as for Change time.
8. **History.** Every client cancel, withdrawal and reschedule, and every artist Cancel and Change time, adds a row to `booking_changes`. Admin shows it on the booking.

Data (a new numbered migration):

- `settings`: `client_change_days integer not null default 3 check (client_change_days >= 0)`, `contact_email text`, `contact_phone text`.
- `bookings`: `cancelled_by text check (cancelled_by in ('artist', 'client'))`, `cancel_reason text check (char_length(cancel_reason) <= 500)`, `manage_token_hash text unique`, `manage_token_expires_at timestamptz`. Existing cancelled bookings get `cancelled_by = 'artist'`.
- `booking_changes`: `id`, `booking_id` (references `bookings`, on delete cascade), `actor` (`artist` or `client`), `kind` (`cancel`, `withdraw` or `reschedule`), `old_starts_at`, `new_starts_at` (null unless `reschedule`), `reason`, `created_at`. Row level security on, no policies.

API (public, Zod-validated; nothing changes on any error):

| Route | Behaviour |
| --- | --- |
| `POST /api/bookings/[code]/manage-link` | Body `{}`. Always 200 `{ "ok": true }`, also for unknown codes, bookings with no online option and when rate limited. Sends the change link only when rule 5 allows an action |
| `GET /api/bookings/[code]/manage?token=` | The public summary plus `canCancel`, `canWithdraw`, `canReschedule` and `lastChangeDate`. 401 `invalid_link` for an unknown, expired or used token |
| `GET /api/bookings/[code]/reschedule-availability?token=&month=` (or `&date=`) | The same shapes as `GET /api/availability`: dates with a free start, or free start times only, with the booking ignored and dates before the deadline removed. Never busy intervals |
| `POST /api/bookings/[code]/cancel` | Body `{ "token", "reason"? }`. Cancels an accepted gig or withdraws a pending request. 200 with the new summary |
| `POST /api/bookings/[code]/reschedule` | Body `{ "token", "start" }`. 200 with the new summary |

Errors: 401 `invalid_link`; 409 `too_late`; 409 `slot_taken` (the page reloads the free times); 409 `not_changeable` (status changed, gig past, no email). Cancel and reschedule are limited to 10 per IP per hour `[DEFAULT]`.

Admin:

- Requests and Gigs label bookings "Cancelled by the client", "Withdrawn by the client" or "Moved by the client on <date>" with the old time, and show the booking's `booking_changes`.
- The Cancel dialog has a checkbox "At the client's request" for clients who phone.
- Settings: the change deadline in days, the contact email and the contact phone. Warn when the contact email is one of the `ADMIN_EMAIL` addresses, because clients will see it.

Contact details: the status page, the manage page and every "get in touch" text show the contact email and phone from settings, and hide each one that is empty.

## Appendix A: database migration

This is the initial schema, `supabase/migrations/0001_init.sql`, which is already in the repository. Apply it only through `npm run db:migrate` or `npm run db:setup` (section 3, Database automation). Tested on PostgreSQL 16. It creates nine tables: `settings`, `bookable_hours`, `acts`, `bookings`, `booking_acts`, `reviews`, `blocked_periods`, `enquiries` and `gallery_items`.

The seed data below is shown as it is after the piano-only scope change (2026-12-02): one act, `piano`. The file `0001_init.sql` was applied before that change and also seeded a second act; it is never edited. Migration `0011_piano_only.sql` removes that act, so every database ends with the seed shown here.

```sql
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
-- acts: one active act, piano (another can be added later through settings)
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
  ('piano',  'Пијано', 'Piano',  30, 15, 2);
```
