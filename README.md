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

There is deliberately no reset or drop command. Schema changes go in a new file such as `supabase/migrations/0002_add_something.sql`; never edit an applied one.

Integration tests use `TEST_DATABASE_URL` when it is set (each test in its own throwaway schema), otherwise an in-memory PostgreSQL (PGlite). They refuse to run if `TEST_DATABASE_URL` equals `DATABASE_URL`.

One manual Supabase step: Authentication, turn off "Allow new users to sign up". `db:setup` reminds you each time.

## Google Calendar setup

To be written by the agent in milestone 3, from section 7.1 of the plan.

## Deployment

To be written by the agent in milestone 13.

## Decisions

Decisions the agent made that the plan does not cover. Newest first.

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
