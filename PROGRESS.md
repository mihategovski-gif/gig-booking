# Progress

The agent ticks a milestone when its "done when" check passes. The owner adds the approval date after checking it personally (see `BUILD_GUIDE.md`, step 5).

| # | Milestone | Agent done | Owner approved | Notes |
| --- | --- | --- | --- | --- |
| 1 | Scaffold: project, both languages, database connection | [x] 2026-11-16 | | `db:setup` created 9 tables, the admin user and the `gallery` bucket; a second run changed nothing. `/mk` and `/en` render (Playwright, desktop and phone). Owner to check: Supabase Table Editor, Authentication > Users, Storage; sign-ups turned off; `git status` does not list `.env.local` |
| 2 | Availability function and unit tests | [x] 2026-11-16 | | `getFreeSlots` in `lib/availability.ts`, pure, no I/O. 26 unit tests in `tests/unit/availability.test.ts` cover every case in section 16, including clock changes on 2027-03-28 and 2027-10-31. Nothing for the owner to set up; to check, run `npm test` |
| 3 | Calendar read and availability endpoints | [x] 2026-11-18 | | `npm run calendar:check` passes: the blocking calendar (`leospaseski@gmail.com`) is readable as free/busy, and the Gigs calendar can be read and written (test event created and deleted). A Busy event at 20:00-21:00 on the Gigs calendar removed the matching start times: for a 1-hour piano gig 19:00-21:00 (after 33 s); for a 4-hour DJ + piano gig on 2026-12-14 every start from 15:30 to 22:00, leaving 10:00-15:00 (after 60 s, the cache limit). Both test events were deleted. New migration `0002_api_role_grants.sql` (applied) gives the server key table access. Owner to check: add a Busy event to the artist's own calendar and see those times disappear from `/api/availability?date=...` within a minute, then delete it |
| 4 | Booking wizard UI | [x] 2026-11-18 | | `/mk/book` and `/en/book` on the real availability endpoint. Playwright at desktop and phone width: a request is completed through the details form, and every date of the month is a button exactly when `/api/availability` says it has a free slot (others struck through, not focusable). `POST /api/bookings` (milestone 5) is answered by the test for now; on the real site the form says it could not be sent until then. Owner to check: open http://localhost:3000/mk/book, choose acts, length, a date and a time, and compare with the artist's calendar |
| 5 | Booking creation, calendar event, emails | [x] 2026-11-18 | | `POST /api/bookings` creates a pending booking (honeypot, 5/hour per IP, Zod, fresh calendar check, one database transaction), a `PENDING` event on the Gigs calendar and emails to the artist and the client. Edge cases 1, 2, 8, 9 and 12 pass in the integration tests. Two-browser test on the real site: one request 201, the other 409 "That time was just taken", one pending booking, a tentative `PENDING · Пијано · ...` event on the Gigs calendar; the test then deleted both. New migrations `0003` (booking function) and `0004` (insert lock, fixes a deadlock the two-browser test found), both applied. Emails: Resend accepts only the Resend account's address until the domain is verified; `ADMIN_EMAIL` is that address. Owner to check: send a request at http://localhost:3000/mk/book (see README, Emails), find it in Supabase `bookings` and on the Gigs calendar, read both emails, then `npm run booking:delete -- <CODE>`. The status page after sending is milestone 7 (shows "not found" for now) |
| 6 | Admin: login, requests, gigs, change time, settings | [x] 2026-11-18 | | `/admin` (Requests, Gigs, Settings), sign-in by Supabase magic link for `ADMIN_EMAIL` only, every rule in section 8.2. On the real site (end-to-end, desktop): Accept turned the `PENDING · Пијано · ...` event into a confirmed `Пијано · ...` event; Decline deleted the other event and its start time was offered again; Change time moved the event; Cancel deleted it; the old session cookie got 401 after sign-out. The test then deleted both bookings. Admin access tests pass (unit: identical login answers, case/space-insensitive match, rate limits, 401 on every admin route with no session, a forged one or another email's; end-to-end: pages redirect, routes 401). "Calendar access lost": one email a day and the admin banner (edge case 11), plus edge cases 2, 3, 4, 5 (cancel after the date), 7 in integration tests. New migration `0005` (applied). End-to-end tests now record emails instead of sending them; `npm run test:e2e:real-email` is the one that sends. Owner to check: sign in at http://localhost:3000/admin/login (README, Admin; same browser), accept or decline a test request, edit Settings. Retrying failed calendar writes is milestone 7 |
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
- [x] Resend account and API key (confirmed by `npm run email:check` on 2026-11-18; until the domain is verified Resend delivers only to the Resend account's own address)
- [ ] `.env.local` created from `.env.example`, including `DATABASE_URL`
- [x] Google service account created and calendars shared (needed before milestone 3; confirmed by `npm run calendar:check` on 2026-11-18)
- [ ] Netlify account (needed before milestone 13)
