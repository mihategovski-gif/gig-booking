# Gig booking

A website where clients book a DJ set, a piano set or both, see the artist's free times from Google Calendar, and send a booking request.

- `BUILD_GUIDE.md`: start here if you are the owner. Setup, building with an agent, deployment.
- `IMPLEMENTATION_PLAN.md`: the full specification the agent builds from.
- `PROGRESS.md`: which milestone is done and what is next.
- `AGENTS.md`: working rules for the coding agent.

## Running locally

Needs Node.js 22 or newer (developed on 26) and a filled-in `.env.local` (see `.env.example` and `BUILD_GUIDE.md`, step 2).

```
npm install               # install dependencies
npm run db:setup          # tables, admin user, gallery bucket; safe to rerun
npm run dev               # dev server at http://localhost:3000/mk and /en
```

Stop the dev server with Ctrl+C.

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server on port 3000 |
| `npm test` | Unit and integration tests (Vitest). Never touch `DATABASE_URL` |
| `npm run test:e2e` | End-to-end tests (Playwright) at desktop and phone width; starts the dev server itself. First time only: `npx playwright install chromium` |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check |
| `npm run build` | `db:migrate`, then the production build (the same command the host runs) |
| `npm run db:setup` | Migrations, then the admin user for `ADMIN_EMAIL`, the public `gallery` bucket and a check of the seed data. Prints what it created and what already existed |
| `npm run db:migrate` | Applies new files in `supabase/migrations/` only |
| `npm run db:status` | Lists applied and pending migrations. Changes nothing |
| `npm run calendar:set -- --blocking <id> --gigs <id>` | Stores the Google calendar IDs in settings (see "Google Calendar setup"). No arguments: shows them |
| `npm run calendar:check` | Tests reading the blocking calendars and writing to the Gigs calendar; removes its test event |

There is deliberately no reset or drop command. Schema changes go in a new file such as `supabase/migrations/0002_add_something.sql`; never edit an applied one.

Integration tests use `TEST_DATABASE_URL` when it is set (each test in its own throwaway schema), otherwise an in-memory PostgreSQL (PGlite). They refuse to run if `TEST_DATABASE_URL` equals `DATABASE_URL`.

One manual Supabase step: Authentication, turn off "Allow new users to sign up". `db:setup` reminds you each time.

## Google Calendar setup

The site reads the artist's busy times from Google Calendar and writes each request and gig to a separate "Gigs" calendar. It signs in as a Google Cloud service account, so there is no Google sign-in screen. `BUILD_GUIDE.md` covers creating the service account and putting its key in `.env.local`.

**1. Share the calendars with the service account** (Google Calendar on a computer; the phone app cannot do this)

The service account's address is `client_email` in its JSON key file (also `GOOGLE_SERVICE_ACCOUNT_EMAIL` in `.env.local`). It ends in `iam.gserviceaccount.com`.

- **Blocking calendars** (the artist's own calendars whose busy times block bookings): Settings > click the calendar under "Settings for my calendars" > "Share with specific people or groups" > "+ Add people and groups" > the service account's address > **See only free/busy (hide details)** > Send. The site never sees event titles from these calendars and never writes to them.
- **Gigs calendar** (a separate calendar the site writes to; create it with "Other calendars" > "+" > "Create new calendar" if it does not exist): same steps, permission **Make changes to events**.

**2. Find each calendar's ID**: Settings > the calendar > "Integrate calendar" > "Calendar ID". The main calendar's ID is the Gmail address; other calendars look like `...@group.calendar.google.com`.

**3. Store the IDs** (until the admin settings screen exists):

```
npm run calendar:set -- --blocking <blocking calendar ID> --gigs <Gigs calendar ID>
```

Several blocking calendars: `--blocking id1,id2`. Without arguments it shows the stored IDs. Running it again with the same IDs changes nothing.

**4. Check the connection**:

```
npm run calendar:check
```

It confirms Google accepts the key, reads free/busy on each blocking calendar (read only), and on the Gigs calendar reads events, creates one test event 500 days ahead and deletes it straight away. For anything that fails it prints which sharing step to fix.

**Only Busy events block.** All-day events (birthdays, holidays, "on tour") are usually created as **Free**. To block a whole day, open the event and set "Show as" to **Busy**.

Events the artist types into the Gigs calendar by hand also block. Events the site created there do not, because their bookings already block.

Free times are cached for 60 seconds, so a new calendar event removes the matching start times within a minute.

## Deployment

To be written by the agent in milestone 13.

## Decisions

Decisions the agent made that the plan does not cover. Newest first.

- 2026-11-18, milestone 4:
  - The booking page is `/mk/book` and `/en/book`. Its heading renders at once; the wizard streams in after the settings are read from the database on each request (no caching, so changes in admin show straight away). If the settings cannot be read, the page shows "Availability can't be loaded right now".
  - The page receives only what the wizard needs: active acts and their names, allowed lengths, the first and last bookable date and the timezone (`PublicBookingConfig` in `lib/booking-wizard.ts`). No calendar IDs, buffers or busy times.
  - `POST /api/bookings` is built in milestone 5 and the status page in milestone 7. Until then, sending the form on the real site shows "Your request could not be sent". The end-to-end test answers that one request itself and checks the data the page sends and the move to `/mk/booking/<code>`; dates and times in the test come from the real availability endpoint.
  - The request body's checks are in `lib/booking-request.ts` (Zod), shared by the form now and the API in milestone 5. The email must look like a real address (stricter than the database's `a@b` check); guests are a whole number up to 100,000; length at most 24 hours. Limits on names, venue and notes match the database.
  - With no `?acts=` parameter, no act is chosen and the calendar asks the visitor to choose one first. Unknown act names in `?acts=` are ignored.
  - The length starts at the allowed value closest to 4 hours.
  - Changing acts or length reads the month again, keeps the chosen date and clears the chosen time. The times for that date are read again; if none are left, the visitor is asked to choose another date.
  - The calendar opens on the current month (artist's timezone) and can go forward to the month of the last bookable date. Free dates are buttons in the Tab order; unavailable dates are plain text, struck through, and not focusable. While the month is loading, dates are muted but not struck through.
  - Month and weekday names come from the message files (`Calendar`), not from the browser. Some browsers have no Macedonian date names and printed English, which also made the server and browser output differ.
  - On 409 the page goes back to the date and time panels, shows "That time was just taken", reads the month and times again and keeps the typed details.
  - The status link returned by the server is followed only if it has the form `/mk/booking/<code>` or `/en/booking/<code>`.
  - "Type of event" is a free text field with examples underneath.
  - The consent checkbox links to `/[locale]/privacy` in a new tab, so the form is not lost. That page is built in milestone 7.
  - The "Is your date not free? Ask anyway" link is left out until the enquiry form exists (milestone 10), so the page has no dead link.
  - The placeholder home page got a "Check availability" button to the booking page, and the top bar became a shared component.

- 2026-11-18, milestone 3:
  - Uses `@googleapis/calendar` instead of `googleapis`. It is the same Google client, published by Google, limited to the Calendar API: under 1 MB instead of 246 MB, which would nearly fill Netlify's 250 MB function size limit.
  - Added `zod` (input validation) and `server-only` (stops `lib/db.ts` and `lib/availability-data.ts` from ever being bundled for the browser). Vitest replaces `server-only` with an empty module.
  - New migration `0002_api_role_grants.sql`. This Supabase project grants no read or write rights on new tables to its API roles, so the server's secret key (`service_role`) got "permission denied". The migration grants `service_role` select, insert, update and delete on the nine tables and the two views, sets the same default for tables added later, and removes every right from `anon` and `authenticated` (the publishable key), which had only TRUNCATE, REFERENCES and TRIGGER. Row level security is unchanged. It skips roles that do not exist, so it also runs on the test database.
  - The calendar IDs are stored with `npm run calendar:set`, which updates only the two calendar columns of the settings row. It refuses values that do not look like a calendar ID (an address with `@`) and refuses a Gigs calendar that is also a blocking calendar, so the site can never write to a blocking calendar.
  - `npm run calendar:check` tests the connection. Its test event on the Gigs calendar is 500 days ahead at 04:00, 15 minutes long, marked Free and tagged `connectionTest`, and is deleted immediately.
  - The calendar cache lives in the server's memory, per month: one read covers the month from the day before (minus the largest setup buffer) to two days after (plus the largest teardown buffer), so gigs past midnight and buffers on the month's edges are covered. The month view and the date view share it. Each server instance has its own cache. Failed reads are not cached. Bookings and blocked periods are read from the database on every request; only Google is cached.
  - Availability returns 503 when the Gigs calendar is not set, as well as when any calendar or the database cannot be read. An empty list of blocking calendars is allowed.
  - On the Gigs calendar, events marked Free and cancelled events do not block, matching the "only Busy blocks" rule for blocking calendars. All-day events run from local midnight to local midnight in the artist's timezone.
  - `hours` must be between the minimum and maximum length and on a length step counted from the minimum (1, 1.5, 2, ... with the defaults). Acts must exist and be active. These checks use the stored settings and return 400 with field errors, like the Zod checks.
  - Dates before today or beyond the booking horizon return no slots without asking Google.
  - The availability responses carry `Cache-Control: no-store`, so browsers and the host never serve stale free times; the 60-second cache is on the server.
  - The admin email and banner for lost calendar access (section 7.4) need the email and admin parts and come in milestones 5 and 6. For now the error kind is logged on the server (`permission`, `not_found`, `auth`, `not_configured`, `other`), without any calendar details.
  - The "done when" check was run with a Busy event on the Gigs calendar, which counts as a hand-made event, never on the blocking calendar, which the agent does not write to. The blocking calendar is read through the same cached path; the artist can repeat the check there by hand.

- 2026-11-16, milestone 2:
  - Added `luxon` and `@types/luxon`.
  - Shared types (`Settings`, `BookableHours`, `Act`) are in `lib/types.ts`, in camelCase, mirroring the database columns.
  - Booking horizon is checked by date: a date is bookable if it is at most `horizon_days` after today in the artist's timezone. Every slot on the last allowed date is offered.
  - Start times are generated in local clock time (10:00, 10:30, ...), so the clock-change rules apply to each start. The gig's end, as a real moment in time, must not be later than the window's closing time.
  - If the window's closing time does not exist on a spring-forward date (for example 02:00 on 2027-03-28), the window closes at the moment the clocks jump. The last gig that night is labelled `22:00 – 03:00` and is 4 real hours long. If the closing time occurs twice, the first occurrence is used, matching the rule for start times.
  - `opens_at` equal to `closes_at` is read as a 24-hour window (the plan's "`closes_at <= opens_at` runs past midnight").
  - A weekday with no `bookable_hours` row is treated as closed.
  - Busy intervals are half-open: a gig whose buffer ends exactly when a busy event starts is allowed.
  - A pending booking whose `expires_at` equals now counts as lapsed (free).
  - `getFreeSlots` throws on programming errors (no acts, unknown act, invalid date, length of 0 or less). It does not check the length against the min/max settings. The API validates all of this with Zod in milestone 3.
  - The busy-list helpers from section 6.2 (`bookingBusyIntervals`, `mergeIntervals`) and `blockRangeFor`/`buffersFor` are pure functions in `lib/availability.ts`, next to `getFreeSlots`, so booking creation can reuse the same buffer rule. Slot labels (`formatSlotLabel`) and local-to-UTC conversion are in `lib/time.ts`.
  - The test "a gig crossing midnight blocks the early hours of the next date" opens Sunday at 00:00 in the test data, because the default window (10:00 to 02:00) has no early-morning starts to block.

- 2026-11-16, milestone 1:
  - Database scripts use TLS but do not verify the server certificate (`rejectUnauthorized: false`), because Supabase's pooler certificate is signed by Supabase's own certificate authority, which Node does not trust by default. The connection is still encrypted. To verify fully, download the CA certificate from the Supabase dashboard and pass it in `scripts/db/connect.ts`.
  - Migration checksums are taken after normalising line endings (CRLF to LF) and removing a byte-order mark, so a Windows checkout and Netlify's Linux checkout agree. `.gitattributes` also stores `.sql` files with LF.
  - If a migration recorded as applied is missing from `supabase/migrations/`, `db:migrate` stops with an error naming it, the same as for a changed checksum.
  - `db:setup` only checks the seed data. It fails with a message if the data is wrong, and never inserts or changes seed rows. If the admin user exists but is unconfirmed, it confirms it; if the `gallery` bucket exists but is private, it makes it public.
  - `db:setup` never prints `ADMIN_EMAIL` or any other value from `.env.local`; it only prints database and project host names.
  - `/` always redirects to `/mk`. Browser-language detection is off, so Macedonian stays the default and visitors switch with the MK/EN link.
  - `/api` and `/admin` are outside the locale routing (the locale proxy skips them), matching the plan's structure.
  - Milestone 1 has a placeholder home page using the plan's headline. The full home page is milestone 7.
  - Kept the `create-next-app` defaults `cacheComponents` and `partialPrefetching` in `next.config.ts`.
  - Raised `@types/node` from 20 to 26 to match the installed Node.js and satisfy Vitest.
  - npm's install-script approval for `@parcel/watcher`, `@swc/core` and `esbuild` was left unapproved; everything works without them.
  - Without `TEST_DATABASE_URL`, integration tests use PGlite, which supports the `btree_gist` overlap constraint (checked: a clashing booking is refused with SQLSTATE 23P01).
  - A Playwright smoke test checks that `/mk` and `/en` render at desktop and phone width. The booking end-to-end test from section 16 comes in later milestones.
  - `next dev` appends a Next.js notice block to the end of `AGENTS.md` and re-adds it if removed, so it is kept.

## Awaiting the owner's confirmation

See section 18 of the plan. The defaults are in use until these are confirmed.
