# Progress

The agent ticks a milestone when its "done when" check passes. The owner adds the approval date after checking it personally (see `BUILD_GUIDE.md`, step 5).

| # | Milestone | Agent done | Owner approved | Notes |
| --- | --- | --- | --- | --- |
| 1 | Scaffold: project, both languages, database connection | [x] 2026-11-16 | | `db:setup` created 9 tables, the admin user and the `gallery` bucket; a second run changed nothing. `/mk` and `/en` render (Playwright, desktop and phone). Owner to check: Supabase Table Editor, Authentication > Users, Storage; sign-ups turned off; `git status` does not list `.env.local` |
| 2 | Availability function and unit tests | [x] 2026-11-16 | | `getFreeSlots` in `lib/availability.ts`, pure, no I/O. 26 unit tests in `tests/unit/availability.test.ts` cover every case in section 16, including clock changes on 2027-03-28 and 2027-10-31. Nothing for the owner to set up; to check, run `npm test` |
| 3 | Calendar read and availability endpoints | [ ] | | |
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
- [ ] Google service account created and calendars shared (needed before milestone 3)
- [ ] Netlify account (needed before milestone 13)
