# Progress

The agent ticks a milestone when its "done when" check passes. The owner adds the approval date after checking it personally (see `BUILD_GUIDE.md`, step 5).

| # | Milestone | Agent done | Owner approved | Notes |
| --- | --- | --- | --- | --- |
| 1 | Scaffold: project, both languages, database connection | [x] 2026-11-16 | | `db:setup` created 9 tables, the admin user and the `gallery` bucket; a second run changed nothing. `/mk` and `/en` render (Playwright, desktop and phone). Owner to check: Supabase Table Editor, Authentication > Users, Storage; sign-ups turned off; `git status` does not list `.env.local` |
| 2 | Availability function and unit tests | [x] 2026-11-16 | | `getFreeSlots` in `lib/availability.ts`, pure, no I/O. 26 unit tests in `tests/unit/availability.test.ts` cover every case in section 16, including clock changes on 2027-03-28 and 2027-10-31. Nothing for the owner to set up; to check, run `npm test` |
| 3 | Calendar read and availability endpoints | [x] 2026-11-18 | | `npm run calendar:check` passes: the blocking calendar (`leospaseski@gmail.com`) is readable as free/busy, and the Gigs calendar can be read and written (test event created and deleted). A Busy event at 20:00-21:00 on the Gigs calendar removed the matching start times: for a 1-hour piano gig 19:00-21:00 (after 33 s); for a 4-hour DJ + piano gig on 2026-12-14 every start from 15:30 to 22:00, leaving 10:00-15:00 (after 60 s, the cache limit). Both test events were deleted. New migration `0002_api_role_grants.sql` (applied) gives the server key table access. Owner to check: add a Busy event to the artist's own calendar and see those times disappear from `/api/availability?date=...` within a minute, then delete it |
| 4 | Booking wizard UI | [ ] | | |
| 5 | Booking creation, calendar event, emails | [ ] | | |
| 6 | Admin: login, requests, gigs, change time, settings | [ ] | | |
| 7 | Scheduled job, home page, status page, privacy page | [ ] | | |
| 8 | Reviews and social links | [ ] | | |
| 9 | Manual gigs and blocked dates | [ ] | | |
| 10 | Enquiries | [ ] | | |
| 11 | Gallery | [ ] | | |
| 12 | Act pages and search visibility | [ ] | | |
| 13 | Hardening and deployment | [ ] | | |

## Owner setup (from BUILD_GUIDE.md)

- [ ] Node.js and Git installed
- [ ] GitHub repository created
- [ ] Supabase project created, sign-ups turned off (tables, admin user and storage bucket are created by `npm run db:setup`)
- [ ] Resend account and API key
- [ ] `.env.local` created from `.env.example`, including `DATABASE_URL`
- [x] Google service account created and calendars shared (needed before milestone 3; confirmed by `npm run calendar:check` on 2026-11-18)
- [ ] Netlify account (needed before milestone 13)
