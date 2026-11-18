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
| `npm run test:e2e` | End-to-end tests (Playwright) at desktop and phone width. Starts its own dev server on port 3100 that records emails in `.playwright/email-outbox.jsonl` instead of sending them, so **no real email is sent**. Two tests use the real database and Gigs calendar and delete what they create. First time only: `npx playwright install chromium` |
| `npm run test:e2e:real-email` | The one test that sends **real** emails: a booking request and its acceptance, three emails to `ADMIN_EMAIL`. Run it only when you want to see them in your inbox |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check |
| `npm run build` | `db:migrate`, then the production build (the same command the host runs) |
| `npm run db:setup` | Migrations, then the admin user for `ADMIN_EMAIL`, the public `gallery` bucket and a check of the seed data. Prints what it created and what already existed |
| `npm run db:migrate` | Applies new files in `supabase/migrations/` only |
| `npm run db:status` | Lists applied and pending migrations. Changes nothing |
| `npm run calendar:set -- --blocking <id> --gigs <id>` | Stores the Google calendar IDs in settings (see "Google Calendar setup"). No arguments: shows them |
| `npm run calendar:check` | Tests reading the blocking calendars and writing to the Gigs calendar; removes its test event |
| `npm run email:check` | Sends one test email to `ADMIN_EMAIL` through Resend and says whether it was accepted |
| `npm run booking:delete -- <CODE>` | Deletes one test booking by its code, with its event on the Gigs calendar. For test requests only: a real request should be declined or cancelled in admin, so the client is told |

There is deliberately no reset or drop command. Schema changes go in a new file such as `supabase/migrations/0002_add_something.sql`; never edit an applied one.

Integration tests use `TEST_DATABASE_URL` when it is set (each test in its own throwaway schema), otherwise an in-memory PostgreSQL (PGlite). They refuse to run if `TEST_DATABASE_URL` equals `DATABASE_URL`.

One manual Supabase step: Authentication, turn off "Allow new users to sign up". `db:setup` reminds you each time.

If port 3100 is busy (another test run still going), `npm run test:e2e` stops with an error instead of reusing that server.

## Google Calendar setup

The site reads the artist's busy times from Google Calendar and writes each request and gig to a separate "Gigs" calendar. It signs in as a Google Cloud service account, so there is no Google sign-in screen. `BUILD_GUIDE.md` covers creating the service account and putting its key in `.env.local`.

**1. Share the calendars with the service account** (Google Calendar on a computer; the phone app cannot do this)

The service account's address is `client_email` in its JSON key file (also `GOOGLE_SERVICE_ACCOUNT_EMAIL` in `.env.local`). It ends in `iam.gserviceaccount.com`.

- **Blocking calendars** (the artist's own calendars whose busy times block bookings): Settings > click the calendar under "Settings for my calendars" > "Share with specific people or groups" > "+ Add people and groups" > the service account's address > **See only free/busy (hide details)** > Send. The site never sees event titles from these calendars and never writes to them.
- **Gigs calendar** (a separate calendar the site writes to; create it with "Other calendars" > "+" > "Create new calendar" if it does not exist): same steps, permission **Make changes to events**.

**2. Find each calendar's ID**: Settings > the calendar > "Integrate calendar" > "Calendar ID". The main calendar's ID is the Gmail address; other calendars look like `...@group.calendar.google.com`.

**3. Store the IDs** in admin, Settings, "Google календари" (one blocking calendar per line). Or from the command line:

```
npm run calendar:set -- --blocking <blocking calendar ID> --gigs <Gigs calendar ID>
```

Several blocking calendars: `--blocking id1,id2`. Without arguments it shows the stored IDs. Running it again with the same IDs changes nothing. Both refuse a Gigs calendar that is also a blocking calendar.

**If the site loses access** (a calendar is no longer shared, or was deleted), the public booking page says availability cannot be loaded, admin shows a red banner naming the calendar and the fix, and the artist gets one email about it per day while it lasts. The banner disappears by itself once the calendar can be read again.

**4. Check the connection**:

```
npm run calendar:check
```

It confirms Google accepts the key, reads free/busy on each blocking calendar (read only), and on the Gigs calendar reads events, creates one test event 500 days ahead and deletes it straight away. For anything that fails it prints which sharing step to fix.

**Only Busy events block.** All-day events (birthdays, holidays, "on tour") are usually created as **Free**. To block a whole day, open the event and set "Show as" to **Busy**.

Events the artist types into the Gigs calendar by hand also block. Events the site created there do not, because their bookings already block.

Free times are cached for 60 seconds, so a new calendar event removes the matching start times within a minute.

## Emails

Emails go out through Resend (`RESEND_API_KEY`, `EMAIL_FROM`). Until the artist's domain is verified in Resend, `EMAIL_FROM` is Resend's test sender (`...@resend.dev`), and Resend then delivers **only to the address of the Resend account itself**. Every other address is refused, including `+tag` variants of it. While testing:

- `ADMIN_EMAIL` should be the Resend account's address, or the artist's "new request" emails are not delivered. `npm run email:check` tells you.
- A client email to any other address is not delivered. The booking itself still goes through; the server log says `email (client: request received): not delivered`.

To send to everyone: Resend > Domains > Add domain, add the DNS records it shows, wait for "Verified", then set `EMAIL_FROM` to an address on that domain, for example `Bookings <bookings@your-domain.mk>`.

**Emails in tests.** Unit and integration tests use a fake mailbox. `npm run test:e2e` starts its own dev server with `EMAIL_OUTBOX_FILE` set, which makes the site append each email (recipient, subject, text, HTML) to `.playwright/email-outbox.jsonl` instead of sending it; the tests read that file and check the content. A production build ignores `EMAIL_OUTBOX_FILE`, so it can never swallow real emails. Only `npm run test:e2e:real-email` sends real emails (three, to `ADMIN_EMAIL`), and only when you run it.

Two end-to-end tests use the real database and Gigs calendar with made-up `example.com` clients: two browsers asking for the same time three months ahead at the same moment (milestone 5), and the artist accepting, declining, moving and cancelling requests four months ahead (milestone 6). Each deletes its bookings and calendar events at the end, also when a check fails.

## Admin

The admin area is at `/admin` (http://localhost:3000/admin locally). Only `ADMIN_EMAIL` can sign in, with a link sent by email; there is no password.

1. Open `/admin/login`, enter `ADMIN_EMAIL`, press "Испрати линк за најава". The page always says a link is on its way "if this address has access", whatever address is typed: it never reveals which address is the admin's.
2. Open the email from Supabase (subject "Your Magic Link" by default) **in the same browser** and click the link. It is valid for one hour; only the newest link works. At most one link per minute is sent.
3. You land on Requests. Sign out with "Одјава" at the bottom of the menu. A session lasts at most 7 days.

Sign-in emails are sent by Supabase (Authentication > Emails), not Resend. Supabase's built-in sender only delivers to the addresses of your Supabase organization's members and sends very few emails per hour; see "Sending sign-in emails with Resend" below to lift both limits.

**Opening the link on another device** (for example requesting it on a laptop and opening the email on a phone): the standard link only works in the browser that asked for it. To make links work anywhere, in Supabase: Authentication > Emails > Templates > Magic link, replace `{{ .ConfirmationURL }}` in the message with `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=magiclink` and save. The site accepts both forms.

**Where links lead.** Supabase sends people back only to its "Site URL" (Authentication > URL Configuration), currently `http://localhost:3000`, or to addresses listed under "Redirect URLs". When the site goes live (milestone 13), set the Site URL to the live address and add `http://localhost:3000/**` to the Redirect URLs.

### Sending sign-in emails with Resend

1. Resend: verify your domain (Domains > Add domain, add the DNS records, wait for "Verified"). Without a verified domain Resend's SMTP also delivers only to the Resend account's own address.
2. Resend: API Keys > Create API key, permission "Sending access". Copy it (`re_...`).
3. Supabase: Authentication > Emails > SMTP Settings > Enable custom SMTP:
   - Sender email: an address on the verified domain, for example `bookings@your-domain.mk`; sender name: the artist's name
   - Host `smtp.resend.com`, port `465`, username `resend`, password: the API key from step 2
4. Save. Then Authentication > Rate Limits: raise "Rate limit for sending emails" if needed (Supabase sets it to 30 per hour once custom SMTP is on).
5. Test: request a link at `/admin/login`. If it does not arrive, Resend > Emails shows whether it was sent and why not.

## Deployment

To be written by the agent in milestone 13.

## Decisions

Decisions the agent made that the plan does not cover. Newest first.

- 2026-11-18, milestone 6:
  - **Sign-in** uses Supabase Auth's REST endpoints directly (`lib/admin-auth.ts`), not `@supabase/ssr`, so the server controls every cookie. `POST /api/admin/login` always answers 200 `{ "ok": true }` with one httpOnly cookie holding a random PKCE verifier, built the same way for every address; for `ADMIN_EMAIL` only, the link is requested from Supabase after the response is sent (Next.js `after`), so neither the answer nor its timing shows whether the address matched. Malformed input (not an email) gets 400, which says nothing about the admin.
  - The link lands on `/admin/auth/callback`. Supabase's standard link carries a code that only works with the verifier cookie, so it must be opened in the browser that asked for it; the callback also accepts the `token_hash` form, which works on any device after a one-line change to Supabase's email template (README, Admin). The end-to-end tests sign in with a `token_hash` link made by Supabase's admin API, which sends no email. A session for any other email is ended at once.
  - **Sessions**: Supabase's access and refresh tokens in two httpOnly, SameSite=Lax cookies (Secure on https). The proxy refreshes the access token on `/admin` and `/api/admin` requests. Every admin page and route asks Supabase about the token (`/auth/v1/user`) and compares its email with `ADMIN_EMAIL`, so a forged, expired or signed-out token is refused (checked live: the old cookie gets 401 after sign-out). The 7 days run from the sign-in time Supabase keeps in the token (`amr`), not from the last refresh. Requests that change something must also come from the site itself (Origin header).
  - Login limits (5 per IP per 15 minutes, one link per minute) and the 7-day session are named constants in `lib/admin-login.ts` and `lib/admin-auth.ts`, like the booking limit: they are not in section 4 or in the database. They are counted in each server instance's memory.
  - `/api/admin/logout` also needs the session (401 otherwise, as every admin route); the Sign out button goes to the login page either way.
  - **Admin is in Macedonian only**, like the artist's emails. Its texts are in `messages/mk.json` under `Admin`. Admin pages are `noindex` (meta tag and `X-Robots-Tag`).
  - The sidebar lists only what exists: Requests (with the number of live pending requests), Gigs, Settings, the calendar status and Sign out. Blocked dates, Enquiries, Gallery and Reviews are added with their milestones, so there are no dead links. Gigs has no "Add gig" yet (milestone 9).
  - **Requests page**: pending requests first (live holds, soonest expiry first, then lapsed ones), then the other website requests of the last 60 days, newest first. Accept is shown only while the hold is live. One optional message box serves both Accept and Decline.
  - **Accept** checks the booking's whole block range (gig plus setup and pack-down) against a fresh read of the calendars and the blocked periods. The conflict dialog lists the busy times only. "Accept anyway" sends `force`, which skips the calendar read; when the calendar cannot be read at all, Accept answers 503 and the card says to try again.
  - Accept rewrites the whole Gigs event from the booking (confirmed, title without `PENDING · `), and creates it again if the artist deleted it in Google.
  - Decline and Cancel store the artist's message in `artist_message`, replacing an earlier one, so the status page (milestone 7) shows the latest. Cancel does not change `decided_at`. The API allows cancelling a pending request too; the screen offers Cancel on the Gigs page and Decline on Requests.
  - **Change time** is for accepted gigs only and the new start must be in the future. Like a manual gig (section 19) it is not bound to bookable hours, notice, horizon or slot step: the artist agreed the time with the client. Length: 15 minutes to 24 hours in whole minutes. Buffers come from the booking's acts. A busy calendar time or blocked period answers 409 `calendar_conflict` (no override, as the plan says "409 if not free"); another booking answers 409 `slot_taken` with that booking's code. The database part is one function (`change_booking_time`, migration `0005`) that takes the same lock as booking creation and first expires lapsed holds (edge case 1).
  - **Calendar access lost** (section 7.4, edge case 11): new table `calendar_status` (one row, migration `0005`). Every Google read (public availability, booking, Accept, Change time) reports to it. Only "permission" and "not found" count; network errors, Google outages and a wrong key do not, because re-sharing would not fix them. The database decides who sends the email, so several server instances failing at once send one; the next is possible 24 hours later. A good read clears the banner, but not the email timer, so a share that flickers still sends at most one email a day. The email and banner name the calendar, the cause, the service account and the permission to grant.
  - **Settings** are saved in one transaction (`update_admin_settings`, migration `0005`) and clear the availability cache. Acts can be edited, switched off and reordered, not added or deleted (only DJ and Piano exist); at least one stays offered. Timezone is typed in and must be a real IANA zone. Social links with an empty address are dropped. The Gigs calendar may not be one of the blocking calendars (as in `calendar:set`).
  - The Gigs page lists bookings whose calendar write failed. The hourly job that retries them is milestone 7.
  - Calendar event and email work shared by booking creation and admin moved to `lib/booking-effects.ts`. Fonts moved to `app/fonts.ts`, shared by the public and admin layouts.
  - **Emails in tests** (owner's request): end-to-end tests no longer send real emails. They start their own dev server on port 3100 (never reusing a running one) with `EMAIL_OUTBOX_FILE`, which makes `sendEmail` append each email to `.playwright/email-outbox.jsonl`; the tests check recipients, subjects and text there. Production builds ignore the variable. The live booking test of milestone 5 now uses `example.com` clients. `npm run test:e2e:real-email` runs the one test that sends real emails. Against a deployed site (`E2E_BASE_URL`) the two live tests are skipped for now, because there is no outbox there; to be settled in milestone 13.
  - Edge case 5: the test covers cancelling after the gig date. Its second half (no review request) needs the scheduled job and reviews (milestones 7 and 8); the test already checks that no review request was recorded.

- 2026-11-18, milestone 5:
  - Steps 4 and 5 of `POST /api/bookings` run in one database function, `create_booking_request` (migration `0003`). The server reaches the database only through the Supabase API, where a function is the way to run several statements in one transaction. It expires lapsed holds, inserts the booking and its acts, and turns an overlap (23P01) into "duplicate" or "slot taken". Only the server key may run it: the publishable key gets "permission denied" (checked against the real project).
  - Migration `0004` makes booking inserts take turns with a transaction-level advisory lock. The two-browser test showed two simultaneous inserts for the same time can deadlock on the overlap constraint; Postgres then cancels one with "deadlock detected" instead of the overlap error, and that client got 503 instead of 409. With the lock, 5 of 5 races on the real database gave one booking and one "slot taken", and 3 of 3 identical double sends gave one booking and the same code twice. `0003` was already applied, so the fix is a new file.
  - When booking creation expires lapsed holds (edge case 1), it also does what expiry means in section 5: deletes their Gigs calendar events and emails their clients "Your request has lapsed" with a link to book again. The scheduled job (milestone 7) will not see them again. A failed event delete sets `calendar_sync_failed`.
  - The same request sent twice in a row (edge case 8): the fresh availability check already sees the first copy and would answer 409. So when the time is taken, the server first looks for a pending booking with the same email (any letter case), start and end, created in the last 2 minutes, and returns its code. Requests that cross in flight are matched inside the database function.
  - The fresh availability check looks at the start's local date and the day before, because a gig starting after midnight belongs to the evening before.
  - If the calendar or database cannot be read during booking, the answer is 503 `{ "error": "booking_unavailable" }`. The form then shows "Your request could not be sent".
  - The calendar event and both emails are sent before the answer goes back, because serverless hosts may stop work once the response is sent. They run in parallel (about 1.5 seconds in total). None of them can fail the request.
  - Rate limit: 5 requests per IP per hour, counted in the server's memory, so each server instance counts separately and a restart starts from zero. Every request after the honeypot counts, including invalid ones. Honeypot hits get the fake success and are not counted. The IP comes from Netlify's `x-nf-client-connection-ip`, else the first `x-forwarded-for` entry. The limit is a named constant in `lib/rate-limit.ts`, not a setting: it is not in section 4 or in the database schema. A limit shared between instances would need a new table; to be revisited in milestone 13.
  - Booking codes use 31 characters (`2`–`9` and `A`–`Z` without `I`, `L`, `O`), drawn with `crypto.randomInt`. If a code already exists (about 1 in 10^14), the server tries a new one, up to 3 times.
  - Resend is called with `fetch`, no Resend package. Each email carries an `Idempotency-Key` (booking id and purpose), so a retry within 24 hours cannot send it twice.
  - Email wording is in the message files under `Emails`. Dates use the month and weekday names from `Calendar`. Every email has a plain-text and an HTML version, and the HTML escapes everything the client typed.
  - The client's "request received" email gives the request code, the gig summary, a line that this is a request and not yet a confirmed booking, the latest time to expect an answer (the hold's `expires_at`), and the status page link. The artist's email (always Macedonian) adds the client's email, phone, venue address, guest count and notes.
  - The admin link in emails and calendar events is `APP_URL/admin#booking-<code>`; the admin requests page (milestone 6) will scroll to that card.
  - Gigs calendar event: title `PENDING · Диџеј + Пијано · <event type>`, with act names in Macedonian (the artist's language) and "PENDING" as in the plan. The description holds the booking code, client name, phone, guests, notes and the admin link, with Macedonian labels. Location is "venue name, venue address". It is created in the artist's timezone, with no guests and no notifications.
  - Server log lines name only what failed and the booking code, never names, emails or phone numbers. When Resend refuses a recipient because the domain is not verified, the log says so in those words.
  - The status page `/[locale]/booking/[code]` and `GET /api/bookings/[code]` are milestone 7. Until then, after a successful request the browser moves to that address and shows the "page not found" screen.
  - `npm run email:check` sends one test email to `ADMIN_EMAIL`. `npm run booking:delete -- <CODE>` deletes one test booking by code, with any Gigs calendar event carrying its `bookingId`. It refuses to run if the Gigs calendar is also a blocking calendar.
  - The live end-to-end test (`tests/e2e/booking-live.spec.ts`) runs once (desktop project), three months ahead. Both clients use `ADMIN_EMAIL`, because Resend's test mode refuses every other address, `+tag` variants included. To be two clients rather than one client sending twice, the second browser (phone width, English) asks for the same date and start 30 minutes shorter, so the gigs overlap completely. At the end, the test deletes every booking it created, found by its own client names, your address and the time it started, one code at a time.
  - Integration tests with PGlite run on one connection, so they cannot show a real deadlock. A two-connection race test runs when `TEST_DATABASE_URL` is set and is skipped otherwise. Another test checks that the function takes the lock.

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
