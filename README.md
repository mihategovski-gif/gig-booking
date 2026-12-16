# Gig booking

A website where clients book live piano, see the artist's free times from Google Calendar, and send a booking request.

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
| `npm run email:check` | Sends one test email to each `ADMIN_EMAIL` address through Resend and says for each whether it was accepted |
| `npm run cron:hourly` | Runs the hourly job once, here on your computer, with `.env.local` (same database, calendar and email as the site; no dev server needed). `-- --url https://your-site` asks that site to run it instead (needs `CRON_SECRET`). See "Hourly job" |
| `npm run booking:delete -- <CODE>` | Deletes one test booking by its code, with its event on the Gigs calendar and its review. For test requests only: a real request should be declined or cancelled in admin, so the client is told |
| `npm run review:demo -- --email <you>` | Creates one test gig, accepted and over two days ago, with you as the client, so you can try leaving a review (see "Reviews"). Add `--en` for English |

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

- Every `ADMIN_EMAIL` address receives the artist's notifications, but only the one that is the Resend account's address actually gets them. The other admins get nothing until the domain is verified (the server log says `email (artist: new request): not delivered`). `npm run email:check` tests each address.
- A client email to any other address is not delivered. The booking itself still goes through; the server log says `email (client: request received): not delivered`.

**Sending through Gmail (no domain needed).** Until there is a domain to verify in Resend, the site can send every email through a Gmail account instead, and then clients and every admin get their emails. Set it up once:

1. In the Google account you want to send from, turn on 2-Step Verification (Google Account > Security).
2. Create an app password: Google Account > Security > 2-Step Verification > **App passwords** (or https://myaccount.google.com/apppasswords). Name it `gig-booking`. Google shows 16 letters in four groups; copy them.
3. Add two lines to `.env.local`:
   ```
   GMAIL_USER=the.gmail.address@gmail.com
   GMAIL_APP_PASSWORD=abcd efgh ijkl mnop
   ```
4. Restart `npm run dev` and run `npm run email:check`: every admin address should show OK.

Emails then come from that Gmail address, with the display name from `EMAIL_FROM` (for example `Bookings`), and replies go to the contact email in Settings when it is set. Gmail sends at most about 500 emails a day from a personal account. The admin whose address is `GMAIL_USER` may find the site's emails under Sent or All Mail rather than the inbox, because Gmail files mail sent to yourself that way. To go back to Resend, delete the two lines and restart.

**Local testing without a verified domain.** Put `EMAIL_OUTBOX_FILE=.local-mail/outbox.jsonl` in `.env.local` and restart `npm run dev`: every email the site sends (to each admin and to clients) is then written to that file, one JSON line each with the recipient, subject and text, and nothing is sent. `.local-mail/` is ignored by Git, and a production build ignores the variable. `npm run email:check` refuses to run while it is set, because it would test nothing; remove the line, or in Git Bash run `EMAIL_OUTBOX_FILE= npm run email:check` (in PowerShell an empty value removes the variable, so this does not work there). The end-to-end tests set their own value and are not affected.

To send to everyone: Resend > Domains > Add domain, add the DNS records it shows, wait for "Verified", then set `EMAIL_FROM` to an address on that domain, for example `Bookings <bookings@your-domain.mk>`.

**Emails in tests.** Unit and integration tests use a fake mailbox. `npm run test:e2e` starts its own dev server with `EMAIL_OUTBOX_FILE` set, which makes the site append each email (recipient, subject, text, HTML) to `.playwright/email-outbox.jsonl` instead of sending it; the tests read that file and check the content. A production build ignores `EMAIL_OUTBOX_FILE`, so it can never swallow real emails. Only `npm run test:e2e:real-email` sends real emails (three, to `ADMIN_EMAIL`), and only when you run it.

Eight end-to-end tests use the real database and Gigs calendar with made-up `example.com` clients (the gallery test uses the real Storage bucket instead): two browsers asking for the same time three months ahead at the same moment (milestone 5), the artist accepting, declining, moving and cancelling requests four months ahead (milestone 6), the hourly job five months ahead (milestone 7), reviews of past test gigs (milestone 8), a manual gig and a blocked date six months ahead (milestone 9), an enquiry turned into a gig seven months ahead, and the admin error messages with test rows eight months ahead (milestone 10), and generated test photos and a test video link in the gallery (milestone 11). Each deletes its bookings, reviews, blocks, enquiries, gallery items, stored files and calendar events at the end, also when a check fails. None of them ever writes to a blocking calendar.

## Admin

The admin area is at `/admin` (http://localhost:3000/admin locally). Only the addresses in `ADMIN_EMAIL` can sign in, with a link sent by email; there is no password. `ADMIN_EMAIL` holds one address, or several separated by commas (`first@example.com,second@example.com`). Each of them receives the artist's notifications (one email each). After adding an address, run `npm run db:setup` so it gets a Supabase user, and set the same value on the host.

1. Open `/admin/login`, enter one of the `ADMIN_EMAIL` addresses, press "Испрати линк за најава". The page always says a link is on its way "if this address has access", whatever address is typed: it never reveals which address is the admin's.
2. Open the email from Supabase (subject "Your Magic Link" by default) **in the same browser** and click the link. It is valid for one hour; only the newest link works. At most one link per minute is sent to each address.
3. You land on Requests. Sign out with "Одјава" at the bottom of the menu. A session lasts at most 7 days.

Sign-in emails are sent by Supabase (Authentication > Emails), not Resend. Supabase's built-in sender only delivers to the addresses of your Supabase organization's members and sends very few emails per hour; see "Sending sign-in emails with Resend" below to lift both limits.

**Opening the link on another device** (for example requesting it on a laptop and opening the email on a phone): the standard link only works in the browser that asked for it. To make links work anywhere, in Supabase: Authentication > Emails > Templates > Magic link, replace `{{ .ConfirmationURL }}` in the message with `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=magiclink` and save. The site accepts both forms.

**Where links lead.** Supabase sends people back only to its "Site URL" (Authentication > URL Configuration), currently `http://localhost:3000`, or to addresses listed under "Redirect URLs". When the site goes live (milestone 14), set the Site URL to the live address and add `http://localhost:3000/**` to the Redirect URLs.

### Sending sign-in emails with Resend

1. Resend: verify your domain (Domains > Add domain, add the DNS records, wait for "Verified"). Without a verified domain Resend's SMTP also delivers only to the Resend account's own address.
2. Resend: API Keys > Create API key, permission "Sending access". Copy it (`re_...`).
3. Supabase: Authentication > Emails > SMTP Settings > Enable custom SMTP:
   - Sender email: an address on the verified domain, for example `bookings@your-domain.mk`; sender name: the artist's name
   - Host `smtp.resend.com`, port `465`, username `resend`, password: the API key from step 2
4. Save. Then Authentication > Rate Limits: raise "Rate limit for sending emails" if needed (Supabase sets it to 30 per hour once custom SMTP is on).
5. Test: request a link at `/admin/login`. If it does not arrive, Resend > Emails shows whether it was sent and why not.

## Hourly job

`POST /api/cron/hourly` runs the scheduled job (plan section 12). It does six things, in this order:

1. **Expires lapsed requests**: a pending request whose hold has run out becomes "expired", its event on the Gigs calendar is deleted and the client gets "Your request has lapsed" with a link to book again.
2. **Retries calendar writes** that failed (Google down, for example), and finishes ones a server stopped halfway: creates a missing event, confirms an accepted gig's event, deletes the event of a declined, expired or cancelled request.
3. **Compares the Gigs calendar with the bookings.** If the artist deleted or moved one of the site's events directly in Google, or there is a site event that should not be there, admin shows it: a red box on **Свирки** (what changed, and what to do) and a line on the request card. The site never copies changes back from Google. The flag goes away by itself once the event matches again (fixed in Google, or rewritten by Change time or Accept).
4. **Sends review requests**: for each accepted gig with an email address that ended at least 24 hours ago and has had no request yet, it emails the client a private review link (see "Reviews"). Gigs whose link would already have stopped working (over 60 days ago) are skipped, as are declined, expired and cancelled requests. If the email cannot be sent, the request is undone and the next run tries again.
5. **Deletes old finished requests**: declined, expired and cancelled requests whose gig is more than 12 months past (Settings, "Барања што не се одржаа се бришат по (месеци)"). Accepted gigs are kept.
6. **Deletes old closed enquiries**: enquiries marked "Затворено" that were received more than 12 months ago (Settings, "Затворените прашања се бришат по (месеци)"). New and answered enquiries are kept, and so is any gig made from one.

Every step is safe to repeat: a second run straight after the first finds nothing to do and changes nothing. Two runs never overlap; a run that finds another one working stops with "already running".

**On the live site** Netlify calls it every hour (`netlify/functions/hourly.mts`). Scheduled functions only run on the published site, so locally nothing runs by itself.

**By hand on your computer**:

```
npm run cron:hourly
```

It runs the job right here against the database and calendar in `.env.local` (your real ones) and prints what it did, for example:

```
  1. Expire lapsed requests: 1 expired (Q2C8RXDWKN)
  2. Retry calendar writes: 0 fixed, 0 still failing
  3. Compare the Gigs calendar: 3 upcoming booking(s) and 3 event(s) checked; 1 newly flagged (7TPH3M9FZA: moved), 0 cleared, 0 still flagged
  4. Send review requests: 1 sent (K7M2Q9XWTA), 0 not sent, tried again next run
  5. Delete old finished requests: 0 deleted (declined, expired or cancelled, ended before 2025-11-19)
  6. Delete old closed enquiries: 0 deleted (closed, received before 2025-11-19)
  Took 2.1 s. Nothing failed.
```

Emails it sends are real, as on the live site ("your request has lapsed", review requests). Add `-- --json` for the full report.

**`CRON_SECRET`** protects the route: without it (or with fewer than 32 characters) the route refuses every call. Make one with

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

and put the same value in `.env.local` and, in milestone 14, in Netlify's environment variables. Then `npm run cron:hourly -- --url https://your-site.netlify.app` makes the live site run the job now. `npm run cron:hourly` without `--url` does not need the secret.

## Public pages

- `/mk`, `/en`: home page. The piano card shows the act's description from admin Settings > Настапи (an empty description shows a placeholder), with a link to the piano page and one to the booking page. Below them, the first six published gallery items and the three newest approved reviews (each section is left out while it has nothing to show).
- `/mk/piano`, `/en/piano`: the piano page: the act's name and description (admin Settings > Настапи), a button to the booking page, the published gallery items marked with the act, and up to six approved reviews of piano gigs (sections with nothing to show are left out). It is the only act page; if piano were switched off in Settings it would have no page. The top bar links to it.
- `/mk/gallery`, `/en/gallery`: the gallery (see "Gallery").
- `/mk/reviews`, `/en/reviews`: approved reviews, their average and count, and the social links.
- `/mk/review/<link>`: the review form, opened only from the review-request email. Not indexed by search engines.
- `/mk/booking/<CODE>`: the client's status page, linked from every email. Shows the status, the request, the artist's message and the email address used, the contact email and phone from Settings, and, while the client may still change the booking online, "Cancel or change" (see "Client cancel and reschedule"). Not indexed by search engines.
- `/mk/booking/<CODE>/manage?token=...`: the manage page, opened only from the one-time link emailed by "Cancel or change". Not indexed by search engines, and it sends no Referer, so the token in its address goes nowhere else.
- `/mk/book`, `/en/book`: the booking page. There is no choice of act: it starts with the length, and every request is for piano. Under the calendar, "Вашиот датум не е слободен? Прашајте сепак" / "Is your date not free? Ask anyway" opens the enquiry form (see "Enquiries").
- `/mk/privacy`, `/en/privacy`: the privacy page (see below). The hold time and the two retention periods on it come from Settings.

The public pages set no cookies at all (the language cookie of `next-intl` is switched off: the language is always in the address).

Search engines: see "Search visibility".

### Placeholders still on the site

Text in brackets is content the artist has not given yet. All are in `messages/en.json` and `messages/mk.json` (search for `[`), except the act descriptions, which are typed in admin.

| Placeholder (English / Macedonian) | Where it shows |
| --- | --- |
| `[ARTIST NAME]` / `[ИМЕ НА УМЕТНИКОТ]` | Top bar, page titles, descriptions and share tags, the structured data, footer, email signature, status and privacy pages (28 texts per language) |
| `[SERVICE AREA]` / `[ГРАД ИЛИ РЕГИОН]` | Page titles and descriptions and the structured data, while admin Settings > "Град или регион" is empty. Type the city or region there and the placeholder disappears by itself; for a different form in each language, type both with a slash: `Скопје / Skopje` |
| `[SHARE IMAGE: replace with a 1200 x 630 photo]` | The picture shown when a page is shared on social media or in a chat: `public/share/default.png` (see "Search visibility") |
| `[SHORT DESCRIPTION OF THE ARTIST AND THE PIANO SETS.]` / `[КРАТОК ОПИС НА УМЕТНИКОТ И НА ПИЈАНО НАСТАПОТ.]` | Home page, under the headline |
| `[HERO VIDEO]` / `[ВИДЕО ЗА НАСЛОВНАТА СТРАНИЦА]` | Home page media area, until there is a video |
| `[PIANO DESCRIPTION]` / `[ОПИС НА ПИЈАНО НАСТАПОТ]` | Home page piano card, while the description in admin Settings > Настапи is empty |
| `[CONTACT EMAIL]` / `[Е-ПОШТА ЗА КОНТАКТ]` | Privacy page (three times) |
| `[CONTACT PHONE]` / `[ТЕЛЕФОН ЗА КОНТАКТ]` | Privacy page |
| `[LEGAL NAME]` / `[ПРАВНО ИМЕ]` | Privacy page, "Who is responsible" |
| `[SOCIAL MEDIA LINKS]` / `[ЛИНКОВИ ДО СОЦИЈАЛНИТЕ МРЕЖИ]` | Footer and the reviews page, while no social links are set. Add them in admin Settings > Социјални мрежи (a name such as Instagram and the full `https://` address); the placeholder then disappears by itself |

The review form also says `[CONTACT EMAIL]` / `[Е-ПОШТА ЗА КОНТАКТ]` for a link that does not work, and the review-request email names `[ARTIST NAME]`.

The status page, the manage page and the client emails show the contact email and phone typed in admin Settings > "Промени од клиентите" instead of placeholders; while those are empty they show nothing.

`[PIANO DESCRIPTION]` also shows on the piano page while the description in Settings is empty. `[ACT DESCRIPTION]` / `[ОПИС НА НАСТАПОТ]` is only for an act other than piano, so it is never shown today.

### Privacy page: points to confirm

The page is written in plain words from what the site actually does. It is not legal advice; please have these checked:

1. **Who is responsible**: the legal name (yours, or a business), and a contact email and phone that will be answered.
2. **Legal basis**: the page says the details are used "because you asked for a booking and agreed to this when you sent the form" (steps before a contract, plus the consent box). Confirm this is the right basis under the Macedonian Law on Personal Data Protection.
3. **Confirmed gigs are kept** with no end date (the plan keeps accepted bookings). The law expects a period, and you may need one anyway for accounting records. Give a number of years and the job can delete them too.
4. **Declined, lapsed and cancelled requests are deleted 12 months after the gig** (Settings; the page shows the current value).
5. **Transfers outside North Macedonia**: Supabase stores the database in Ireland (EU); Resend, Netlify and Google are US companies. Check whether their standard data-processing terms are enough, and accept them in each service's account if needed.
6. **Email copies**: "the email service keeps a copy for a short time". Resend keeps sent emails for a period set by its plan; confirm the wording.
7. **"We will answer within one month"** for requests to see, correct or delete details.
8. **The supervisory authority**: the page names the Personal Data Protection Agency (Агенција за заштита на личните податоци).
9. **Read the Macedonian text** as a native speaker; it should say the same as the English.
10. The date at the top ("Last updated: 23 November 2026") should change whenever the text does.
11. **Reviews** (added in milestone 8): the page says a review is published only after the artist reads it, with the chosen name, event type, act and month; that the artist may reply or take it down but not change it; and that a review is kept as long as its gig. Check that this is how you want to treat reviews, and whether publishing them needs anything more than the client sending the form (the form states plainly what is shown).
12. **Enquiries** (added in milestone 10): the page says what an enquiry stores, that it is used only to answer the question and reserves nothing, and that closed enquiries are deleted 12 months after they were sent (Settings). New and answered ones are kept until the artist closes them. Check this is how you want to treat them.
13. **Photos and videos** (added in milestone 11): the page says the gallery may show guests, that hidden details such as the location are removed before a photo is stored, that anyone in a photo or video can ask for it to be taken down at `[CONTACT EMAIL]`, and that YouTube or Vimeo are contacted (and may set cookies) only when a visitor presses play. The cookie section and the Supabase line now mention this. Check that this is how you want to treat photos of guests.
14. **Request counts per IP address** (changed in milestone 14): the page now says the counts are stored in the database under a code made from the IP address with a secret key (HMAC), never the address itself, and deleted after 24 hours. Such a code is still personal data in law; confirm the wording, and have the Macedonian sentence checked.
15. **Gmail as the email service** (added in milestone 14): while the site sends through Gmail (DEPLOYMENT.md, 3A), Google sends the emails instead of Resend. The "Who else handles your details" list names Resend for emails; change that line if you stay with Gmail for launch.

## Reviews

How it works (plan section 11):

1. About a day after an accepted gig, the hourly job emails the client a private link (`/mk/review/...` or `/en/review/...`, in the client's language). Only gigs with an email get one; declined, expired and cancelled requests never do.
2. The link works once, for 60 days after the gig (Settings, "Линкот за рецензија важи"), and only while the gig is still accepted. The database stores only a fingerprint (hash) of the link, so even someone reading the database cannot make a working link.
3. The client chooses 1 to 5 stars, writes up to 1,000 characters and a display name (suggested: first name and last initial). You get an email "Нова рецензија" with a link to admin.
4. In admin, **Рецензии** (the number shows how many wait): **Одобри** publishes it, **Сокриј** takes it off the site (and **Објави повторно** brings it back). A published review can get a public reply. Nobody can change the client's stars, text or name, not even admin; the database refuses it.
5. Published reviews appear on `/mk/reviews` and `/en/reviews` (with the average and count of published reviews) and the newest three on the home page. Only the display name, event type, act and month of the gig are shown: never the email, phone or venue address.

**Try it yourself.** The quickest way is a script that makes a past test gig with you as the client (you can also add a past gig with your email in admin, Свирки > Додај свирка; it gets a review request the same way):

```
npm run review:demo -- --email <the Resend account's address>
npm run cron:hourly
```

The first command creates one test gig (piano, accepted, over two days ago, in Macedonian; add `--en` for English) with you as the client and prints its code. The second sends you the real review-request email ("Како помина вашиот настан?"). With `npm run dev` running, open the link in it, leave a review, then sign in at http://localhost:3000/admin/reviews and press **Одобри**. The review now shows on http://localhost:3000/mk/reviews and on http://localhost:3000/mk. Open the link again: it says a review was already sent. Finally delete the test gig and its review with `npm run booking:delete -- <CODE>`. Until the domain is verified in Resend, use the Resend account's own address, or the email is not delivered.

## Manual gigs and blocked dates

**Add a gig agreed by phone** (plan section 19): admin, **Свирки** > **Додај свирка**.

1. Tick the act(s), choose the date, start time (any minute) and length in hours. Setup and pack-down are added automatically, as for website requests.
2. Fill in the client's name, type of event and venue. Address, email, phone, guests and notes are optional. Choose the language for emails.
3. "Испрати потврда до клиентот по е-пошта" can only be ticked when there is an email. Without an email the client gets no email from the site at all: no confirmation, time change, cancellation or review request.
4. **Додај ја свирката.** The gig is saved as accepted ("Рачно додадена" in the list), its time disappears from the public booking page, and a confirmed event appears on the Gigs calendar.

Bookable hours, notice and the booking horizon do not apply, and past dates are allowed (to record a gig that already happened). A gig that has already ended gets no calendar event; if it has an email and ended in the last 60 days, the client gets a review request at the next hourly run.

- **Another request or gig at that time**: the gig is not added and the message names that booking's code. There is no override: move or cancel the other booking first.
- **Something busy in Google Calendar or a blocked date at that time**: a warning lists the busy times, with **Додај сепак** (add anyway). That is normal when you already typed the gig into Google by hand: add it anyway, then delete your hand-made event, because the site now has its own.

**Block dates off** (plan section 20): admin, **Блокирани датуми** > **Додај блок**.

- "Цели денови" (on by default) blocks from midnight of the first day to midnight after the last day. Untick it to block from a start time on the first day to an end time on the last day.
- The note is only for you. Visitors just see those dates and times as unavailable.
- Requests and gigs already inside the block are **not** changed. The block is saved and shows a red-bordered list of them, so you can cancel or decline any that cannot go ahead.
- **Измени** changes a block; **Избриши** removes it and the time is free again straight away.
- Blocks are never written to Google Calendar. The page lists current and upcoming blocks.

## Enquiries

For a date that shows no free time, a client can still ask (plan section 23). An enquiry is a question, not a booking: it holds no time, writes nothing to Google Calendar and has no status page. The form, its confirmation and both emails say so.

**What the client does**: on the booking page, under the calendar, "Is your date not free? Ask anyway" opens the form, with the length and date already chosen. Required: the date (today up to the last bookable date), name, email and the consent box. Optional: length, preferred start time, phone and a message. After sending, the page says "Question sent" and that nothing is reserved; the client stays on the booking page.

**Emails**: you get "Ново прашање за <date>: <name>" with everything they wrote and a link to admin. The client gets "Your question about <date>" / "Вашето прашање за <date>", which says it is a question, not a booking, and that you will reply directly. The site sends no replies: answer by your own email or phone.

**Admin, Прашања** (the number shows how many are new), newest first:

- **Означи како одговорено** once you have replied; **Затвори** when it is done. Closed enquiries are deleted automatically 12 months after they arrived (Settings, "Затворените прашања се бришат по (месеци)").
- **Направи свирка** opens Add gig filled in from the enquiry (act, date, preferred start or 20:00, length or 2 hours, name, email, phone, language). Add the type of event and the venue and save. If the date is blocked or busy in Google Calendar you get the usual warning with **Додај сепак**. Once saved, the enquiry shows "Одговорено" and the gig's code, and the gig is on Свирки and the Gigs calendar like any manual gig.

**Try it yourself** (with `npm run dev` running):

1. Open http://localhost:3000/en/book (or `/mk/book`) and under the calendar press "Is your date not free? Ask anyway".
2. Choose a date, fill in your name, **the Resend account's address** as the email (until the domain is verified Resend delivers only there), tick the consent box and press "Send question". The page shows "Question sent" and "This is not a booking".
3. Your inbox: two emails, "Your question about ..." (what the client gets) and "Ново прашање за ..." (what you get).
4. http://localhost:3000/admin: the menu shows **Прашања 1**. The card says "Ново". Press **Направи свирка**, add a type of event and a venue, save: the card turns "Одговорено" with the gig's code. Then delete that test gig with **Откажи** on Свирки (or `npm run booking:delete -- <CODE>`) and press **Затвори** on the enquiry.

## Client cancel and reschedule

Clients can cancel or move their own gig without phoning you (plan section 24). What passes the rules happens at once; you get an email each time.

**The rules** (Settings > "Промени од клиентите"):

- A **confirmed gig** can be cancelled or moved online while it is at least **3 calendar days** away, in Skopje time: for a gig on the 20th, until the end of the 17th. The number is a setting (0 to 60).
- A **new date** must also be at least that many days away, and only times you are free are offered: the same check as the booking page (bookable hours, setup and pack-down, notice, how far ahead, your Google calendars, blocked dates, other bookings), with the gig itself left out. The length and act stay the same; for a different length the client has to contact you.
- A **request you have not answered** can be withdrawn at any time.
- A gig with **no email** (added in admin without one) cannot be changed online.

**What the client does**: on the status page, "Cancel or change" / "Откажи или промени" emails a link to the address used for the booking, because the status link is often forwarded to a venue or a planner and must not be enough on its own. The link works once, for 60 minutes; a new one can be asked for after 5 minutes. On the page it opens, the client either picks a new date and start time (the same calendar as the booking page, opening at the gig's month) and presses "Move the booking", or gives an optional reason and cancels ("Withdraw the request" for a request). Opening the page changes nothing.

**What happens**: a move updates the event on the Gigs calendar and frees the old time; a cancel deletes the event and frees the time. The client gets "New time for your booking" or "Your booking is cancelled" ("as you asked"); you get "Клиентот ја премести свирката" or "Клиентот откажа", with the reason. In admin, **Свирки** lists the clients' changes of the last 30 days at the top, each gig and request shows its history, and a cancelled booking shows "Откажано од клиентот" or "Повлечено од клиентот".

**When a client phones to cancel**: use **Откажи** on Свирки and tick "На барање на клиентот". The booking then counts as cancelled by the client, and their email says it was cancelled at their request.

**Contact details** (Settings > "Промени од клиентите"): the contact email and phone are shown on the status and manage pages and at the end of every client email, and the contact email is where clients' replies go (Reply-To). Use an address clients may see; Settings warns if it is one of the admin sign-in addresses. Leave a field empty and it is not shown.

**Try it yourself** (with `npm run dev` running):

1. In admin, Свирки > Додај свирка: a gig more than 3 days ahead, with **the Resend account's address** as the client's email (until the domain is verified Resend delivers only there).
2. Open the status page from the confirmation email (or http://localhost:3000/en/booking/CODE), press "Cancel or change", and open the link in the email that arrives.
3. Move the gig: it moves on your Gigs calendar and you get two emails. Ask for a new link on the status page and cancel it: the event disappears.
4. Delete the test gig with `npm run booking:delete -- <CODE>`.

## Gallery

Photos and videos from past gigs (plan section 21). Admin, **Галерија**.

**Upload a photo** ("Прикачи фотографија"): choose a JPEG, PNG or WebP file of at most 8 MB (Settings > Галерија), write the description in Macedonian and English, optionally choose the act, the type of event and the order, tick "Објави на сајтот" and press **Прикачи**.

First, **your browser** checks the file (type and size), turns it upright, shrinks it so its longer side is at most 2000 pixels and saves it again (the button says "Се подготвува…"). Only that smaller copy is sent, normally well under 1 MB and never over 3.5 MB, because the host (Netlify) refuses requests over about 6 MB, which is about 4.5 MB of photo. A photo the browser cannot open (damaged, or a format it does not read) is not sent; the page says so and suggests another browser or saving the photo as JPEG first. Video posters go through the same steps.

Then, before the photo is stored, the site checks and cleans it again:

- checks from the file's content (not its name) that it really is a JPEG, PNG or WebP; anything else is refused ("Ова не е JPEG, PNG или WebP фотографија."), as is a file over the limit;
- turns it upright if the camera stored it sideways, and shrinks it so its longer side is at most 2000 pixels;
- removes every hidden detail: GPS location, camera, date, copyright and colour profile (EXIF, XMP, IPTC, ICC, PNG text);
- stores it in the public Supabase Storage bucket `gallery` under a random name (your file name is never used).

The description is also what screen readers read out for the photo, so **a photo can only be published with a description in both languages**: "Објави на сајтот" stays greyed out until both are filled in, the server refuses it, and the database refuses it too. You can upload a photo unpublished and add the second description later with **Измени**.

**Add a video** ("Додај видео"): paste a YouTube or Vimeo link (it must start with `https://`; Settings > Галерија chooses which of the two sites are allowed). Any common form works (`youtube.com/watch?v=...`, `youtu.be/...`, Shorts, `vimeo.com/123456`, unlisted Vimeo links with their code). The description is optional for videos. You can add a "насловна слика" (poster) that shows before the video is played; without one, a dark area with a play button shows. Visitors' browsers contact YouTube or Vimeo only when they press **Play**, and then through `youtube-nocookie.com` or Vimeo with "do not track".

**For each item**: **Измени** (descriptions, act, type of event, order, poster for videos), **Објави** / **Тргни од сајтот**, **Избриши** (the item and its stored photo or poster). Order: a smaller number comes first; with the same number, the newest is first.

Publish only photos and videos you have the right to use, and ask guests who can be recognised before posting them (the page says so too).

**Where it shows**

- `/mk/gallery`, `/en/gallery`: every published item in a grid, with filter buttons for the type of event (only the ones that occur; there is no act filter, as piano is the only act). Clicking a photo or video opens it large; the arrow keys move between items, Escape closes, and Tab stays inside while it is open.
- The home page: the first six published items, with a link to the whole gallery. The top bar has a Gallery link.
- The piano page (`/mk/piano`, `/en/piano`) shows the items marked with the act "Пијано".

**Try it yourself** (with `npm run dev` running):

1. Sign in at http://localhost:3000/admin and open **Галерија**.
2. Upload a photo from your phone: both descriptions, act "Пијано", type "Свадба", tick "Објави на сајтот", **Прикачи**. It appears under "Во галеријата" as "Објавено". Open its picture in a new tab and save it: in the file's properties there is no camera, date or location any more.
3. Upload a second photo with only the Macedonian description: "Објави на сајтот" cannot be ticked. After uploading, its card says it cannot be published; add the English description with **Измени** and tick it there.
4. Add a video: paste a YouTube link, give it a description, act "Пијано", tick "Објави на сајтот", **Додај видео**.
5. Open http://localhost:3000/en/gallery: three items. Press "Wedding": the first photo and the video; press "All" again. Click the first photo: it opens large; press → and ←, then Escape. Open the video and press **Play video**: it plays from YouTube.
6. Open http://localhost:3000/en: the items show under "From past gigs".
7. Back in admin, press **Избриши** on each test item. In Supabase, Storage > `gallery` is empty again.

## Search visibility

So that people searching for a pianist in your area find the site, and shared links look good (plan section 22).

**What the site does**

- **Titles and descriptions**: every public page has its own title (about 60 characters) and description (about 155) in each language, in `messages/mk.json` and `messages/en.json` under `Seo`. They use `[ARTIST NAME]` and the city or region from admin Settings > "Град или регион" (`[SERVICE AREA]` / `[ГРАД ИЛИ РЕГИОН]` while it is empty). The browser tab shows the title.
- **The piano page** `/mk/piano`, `/en/piano` (see "Public pages"), linked from the home page and the top bar.
- **Language signals**: `lang="mk"` or `lang="en"` on each page, a canonical address, and links to the same page in the other language (`hreflang` mk, en, and x-default, which is the Macedonian page because `/` opens Macedonian).
- **Sharing**: Open Graph and Twitter card tags on every public page, with the share image `public/share/default.png` (1200 x 630).
- **`/sitemap.xml`**: the 6 public pages in both languages (12 addresses), each with its other-language version. The piano page would be left out if piano were switched off in Settings.
- **`/robots.txt`**: allows the site; disallows `/admin`, `/api`, the booking status pages (`/mk/booking/`, `/en/booking/`) and the review-link pages (`/mk/review/`, `/en/review/`), and names the sitemap.
- **Private pages are `noindex`**: the booking status, review-link and admin pages carry `<meta name="robots" content="noindex, nofollow">`, and they and every `/api` address also send the header `X-Robots-Tag: noindex, nofollow`. They are not in the sitemap and have no canonical or share tags.
- **Structured data** on the home page: the artist as a schema.org `MusicGroup` with name, address, description, area served and, once added in Settings, the social links (`sameAs`). No rating or review markup, as the plan asks.
- **Every address is built from `APP_URL`**: canonical links, `hreflang` links, sitemap entries, the sitemap line in robots.txt, the share image and the structured data. While developing it is `http://localhost:3000`; on Netlify set `APP_URL` to the real address (for example `https://www.your-domain.mk`, no slash at the end) and they all switch.

**Replacing the share image**: make a 1200 x 630 pixel PNG (a photo with your name on it works well; keep important parts away from the edges, as some apps crop it), save it as `public/share/default.png` over the placeholder, and deploy. To use a JPEG instead, also change `SHARE_IMAGE` in `lib/seo.ts`.

**Check it yourself** (with `npm run dev` running):

1. **Titles**: open each of these and read the browser tab: http://localhost:3000/mk, http://localhost:3000/mk/piano, http://localhost:3000/mk/book, http://localhost:3000/mk/gallery, http://localhost:3000/mk/reviews, http://localhost:3000/mk/privacy, and the same with `/en`. Every one is different. To see the description and the other tags, press F12, open **Elements** and expand `<head>`.
2. **Service area**: in admin Settings type `Скопје / Skopje` in "Град или регион" and save; reload http://localhost:3000/mk/piano (tab: "Пијано во живо за свадби и настани во Скопје | …") and http://localhost:3000/en/piano ("… in Skopje | …"). Empty it again if you like.
3. **Sitemap**: http://localhost:3000/sitemap.xml lists 12 addresses; none contains `booking`, `review/`, `admin` or `api`.
4. **robots.txt**: http://localhost:3000/robots.txt.
5. **noindex**: open http://localhost:3000/en/booking/K7M2Q9XWTA, press F12, **Network**, reload, click the first line (`K7M2Q9XWTA`): under Response Headers, `X-Robots-Tag: noindex, nofollow`; in **Elements**, `<meta name="robots" content="noindex, nofollow">`. The same for http://localhost:3000/admin/login and http://localhost:3000/api/reviews (header only, it is not a page). A public page such as http://localhost:3000/en has no such header and `index, follow` in its tag.
6. **Share previews**: preview tools must reach the site, so they work only once it is online. Locally, press Ctrl+U on http://localhost:3000/en/piano and search (Ctrl+F) for `og:`: title, description, address and image. After deployment, paste a page address into https://www.opengraph.xyz/ or Facebook's https://developers.facebook.com/tools/debug/ , or send it to yourself in WhatsApp or Viber, and you should see the share image, title and description.
7. **Structured data**: press Ctrl+U on http://localhost:3000/mk, search for `ld+json`, copy the whole `<script type="application/ld+json">…</script>` line, and paste it at https://validator.schema.org/ ("Code snippet", then "Run test"): one `MusicGroup`, no errors. Google's Rich Results Test will probably find no "rich result" items; that is expected, as Google has no special search result for this type, though it still reads the data.

**Your own steps once the site is live** (only you can do these, with your Google account):

1. **Google Search Console**: go to https://search.google.com/search-console, choose **Add property**. "Domain" (recommended) asks you to add a TXT record at your domain registrar; "URL prefix" with your `https://` address can instead be verified with the HTML tag option (send the tag to the developer to add). Wait until it says verified.
2. **Submit the sitemap**: in Search Console, **Sitemaps**, type `sitemap.xml` and press **Submit**. After a few days it should say "Success" with 12 discovered pages.
3. **Ask Google to look now** (optional): **URL inspection**, paste `https://<your domain>/mk`, then **Request indexing**; repeat for `/en` and `/mk/piano`.
4. **Google Business Profile**: go to https://business.google.com, add your business with your artist name, a category such as "Musician" or "Pianist", choose that you serve customers at their locations (so no street address is shown) and add your service area, your website (`https://<your domain>/mk`), phone and some photos. Google then verifies you (by phone, email, video or postcard). This is what makes you appear on Google Maps and in "pianist near me" searches. Reviews there are Google's own and separate from the site's.
5. Optional: Bing Webmaster Tools (https://www.bing.com/webmasters) can import everything from Search Console in one step.

## Deployment

Every step, from the database to hosting, the hourly job, email and the domain, is in **[DEPLOYMENT.md](DEPLOYMENT.md)**, with a checklist for after the first deploy.

## Decisions

Decisions the agent made that the plan does not cover. Newest first.

- 2026-12-16, milestone 14 (first deploy, https://pianobookings.netlify.app):
  - **Unknown act addresses are answered 404 by the proxy.** On the deployed site the first request for an address such as `/en/dj` got status 200: with Partial Prefetching, Next.js sends the act page's shell for a param `generateStaticParams` did not list before the page's `notFound()` runs, and only caches the 404 for later requests (reproduced with `next build` + `next start`). `dynamicParams = false` is refused with `cacheComponents`, `ensureStatic = 'navigation'` does not fit a page that reads uncached data, and dropping `generateStaticParams` made every unknown address 200. So `proxy.ts` now rewrites `/mk/<x>` and `/en/<x>`, where `<x>` is neither a page in `PUBLIC_PATHS` nor an act id, to an address no route matches, and Next.js answers its standard 404 before anything renders (`unknownActPath` in `lib/seo.ts`). A unit test keeps that list in step with the page folders under `app/[locale]`, and the end-to-end check asks for a never-visited address. An act switched off in admin still shows "not found" from the page itself.
  - **Netlify settings found on the first deploy**: new sites in this team had visitor access protection (Netlify team login) on all deploys, which also blocks the hourly job; turned off for this site at the owner's request. The free plan cannot limit a variable to the build, so `DATABASE_URL` is available to functions too (the code still never reads it there).
  - **Supabase Auth**: Site URL set to the live address, redirect allow list `https://pianobookings.netlify.app/**` and `http://localhost:3000/**`; public sign-ups were already off. Changed through the Management API with a token scoped to this project (Auth config and Project settings, read and write).

- 2026-12-06, milestone 14 (hardening and deployment):
  - **Rate limits counted in the database** (plan sections 8.1, 8.2, 14 and 24; three "Before launch" items). On a serverless host each instance counted on its own and started from zero, so the in-memory limits did little. Migration `0013_rate_limits.sql` (applied) adds `rate_limit_hits` (row level security on, no policies, server key only; checked live: the public key gets "permission denied"), `rate_limit_hit()` and `prune_rate_limits()`. Every limit now uses it: bookings, enquiries, reviews, the change link, client cancel and reschedule (together), admin sign-in per IP and the sign-in link per address (`sharedRateLimiter` in `lib/rate-limit-data.ts`). Same numbers as before. Two changes of meaning: the windows are **fixed** (the count starts again on the hour, so at most twice the limit can pass around a boundary), and refused requests are counted too. The client is stored only as HMAC-SHA256 of the IP (or the admin address) keyed with `SUPABASE_SECRET_KEY`, never the IP itself: a plain hash of an IPv4 address could be reversed by trying them all. Rotating that key just starts the counts again. If the database cannot be reached the request is **allowed** and the failure is logged without the key, so a limit can never take the site down. The in-memory limiter stays for tests, and the end-to-end test server uses it (`RATE_LIMITS_IN_MEMORY=1`, set by `playwright.config.ts`): with the shared count, test runs in the same hour used up each other's 5 bookings and the third run got 429. A production build ignores the variable, like `EMAIL_OUTBOX_FILE`. Your own `npm run dev` uses the shared count, so more than 5 test bookings an hour from your computer get "too many requests" until the next hour.
  - **Admin sign-in**: both limit checks now run after the response is sent (Next.js `after`), for every address alike. They need a database call, and doing it only for admin addresses before answering would make the answer's timing reveal them (plan section 8.2). The response is the same neutral one as before.
  - **Hourly job, housekeeping step**: after task 6 it deletes rate-limit windows that started more than 24 hours ago (`RATE_LIMIT_KEEP_HOURS`; the longest window is one hour), reported as `rateLimits` and as "rate-limit windows deleted" in the log line. It needs no settings, so it runs even when they cannot be read. This is the second place the app deletes rows in bulk (after task 5); the rows hold no personal data.
  - **Review form**: its two length limits moved to `lib/review-limits.ts`. The form imported them from `lib/reviews.ts`, which (through `lib/email.ts`) loads nodemailer, and Turbopack then failed to build the review page at all. A unit test (`tests/unit/client-imports.test.ts`) now follows every browser component's imports through `lib/` and fails if any reaches Node's built-ins, nodemailer, `pg`, `sharp`, the Google client or `server-only`.
  - **Production build checked**: `next build` succeeds; under `next start` every public page, the sitemap, robots.txt, `/api/availability`, `/api/reviews`, the change-link route (through the new limiter) and the admin login answer correctly, and admin API routes give 401. The log line "page metadata: settings unavailable ... During prerendering, fetch() rejects" comes from the prerender pass only: page titles are made at request time and do show the settings (checked by setting the service area to "Skopje" for a few seconds; it was set back to empty).
  - **End-to-end**: the client-change test now expects one "moved" and one "cancelled" email per `ADMIN_EMAIL` address; the admin-access test, about 100 requests in a row, has 120 seconds instead of 30, because the dev server compiles each route on its first request and the run timed out beside the other workers.

- 2026-12-03, milestone 13 (client cancel and reschedule), as built:
  - **Database** (migration `0012_client_changes.sql`, applied): the three settings; on `bookings` `cancelled_by`, `cancel_reason`, `manage_token_hash` (SHA-256 of the link's token; the token itself is never stored) and `manage_token_expires_at`; the `booking_changes` table. Bookings cancelled before 0012 count as cancelled by the artist and have no history rows. A trigger records every cancellation, whatever path cancels (admin or client), and defaults `cancelled_by` to the artist; the two functions that change times (`change_booking_time`, replaced in 0012, and the new `client_reschedule_booking`) record time changes. `client_cancel_booking` and `client_reschedule_booking` lock the booking and check the link, the status and the deadline again inside the transaction, reading the timezone and the number of days from settings, so the server's and the database's checks cannot disagree.
  - **Deadline arithmetic**: the gig's local start date minus the days is the last day; a client may act while today's local date is on or before it. With 0 days, changes are possible until the gig starts. The new date must be on or after today plus the days.
  - **Change link limits**: one link per booking per 5 minutes, enforced in the database (so it holds across server instances): a new link is stored only when the current one would expire within 55 minutes. A successful action voids the link, so the client can ask for a new one straight away. Per IP: 10 link requests per hour, and 10 cancel or reschedule attempts per hour together, counted in memory like the other limits. Asking for a link always answers the same (also for unknown codes and when limited); only a database failure answers 503, so the page can say to try again.
  - **Reschedule**: the free times come from the same pure `getFreeSlots`; the availability service got an option to ignore one booking and to take its length and act as stored (not checked against the current length settings, so a gig added in admin with an unusual length can still be moved). The gig's current start is not offered. The final check reads the calendars fresh, then the database's overlap rule decides. A start that is not offered (off the slot step, outside hours) is refused as `slot_taken`; a date that is too soon is a 400.
  - **Manage page**: no Referer leaves it (`referrer: no-referrer`), the language switch leads to the status page (the token is not carried over), the calendar opens at the gig's month. The Book page's date and time panels were moved into `components/booking/slot-panels.tsx` and are shared, unchanged.
  - **Status page**: "You cancelled this booking" / "You withdrew this request" when the client did; after the deadline it says until when changes were possible and shows the contact details. `[CONTACT EMAIL]` and `[CONTACT PHONE]` there were replaced by the settings; the privacy page and the review page keep their placeholders, because they are legal text the artist confirms (suggestion: fill them from Settings too once the details are final).
  - **Admin**: "Промени од клиенти (последни 30 дена)" at the top of Свирки (cancelled gigs leave the gig table, so they would otherwise only show under Requests, and only for website requests); history lines on request cards and gig rows; a warning in Settings when the contact email is an admin address (only a yes/no leaves the server).
  - **Emails**: the contact block and Reply-To are added to every client email (requests, decisions, enquiries, review requests), not only the new ones, because every one says "reply to this message". Artist emails get neither.
  - **Not changed**: `db:setup` still lists the nine tables of `0001` (as it already did not list `calendar_status` and `job_runs`).
- 2026-12-02, client cancel and reschedule (planned before it was built):
  - **Owner's rules**: a client may cancel or reschedule a confirmed gig online up to 3 days before it; a new date must also be at least 3 days away, and the artist must be free at the new time. Changes that pass take effect immediately (owner's choice), the artist gets an email. Both the old and the new date must meet the deadline (owner's choice). Days are local calendar dates in Skopje time, so for a gig on the 20th the last day is the 17th (owner's choice). Plan section 24, with edge cases 19 to 25.
  - **Defaults the agent chose**, listed in plan section 18: a pending request can be withdrawn at any time; a reschedule keeps the length; actions need a one-time link emailed to the booking's address (valid 60 minutes), because the status link is often forwarded; contact email and phone in Settings, used as Reply-To on client emails (fixing "reply to this email" replies that went to the sending address); the artist's Cancel gets "At the client's request".
  - **Milestones**: this is the new milestone 13; Hardening and deployment moved to 14.

- 2026-12-02, scope change before milestone 13:
  - **Piano only** (owner's instruction, a change to the plan, which offered DJ and piano). `IMPLEMENTATION_PLAN.md` now describes a piano-only site everywhere: product summary, settings and buffers, the booking wizard (no act choice; it starts with the length), screens, the API examples, the piano page as the only act page, search texts, tests and the seed data. The `acts` and `booking_acts` tables stay, with one active act, `piano`, so another act could be added later.
  - **Database**: before any change the owner's database had 0 bookings, 0 `booking_acts` rows, 0 gallery items and 0 reviews referring to `dj` (also 0 enquiries; only the `acts` row itself). New migration `0011_piano_only.sql` (applied) deletes the `dj` act, clears it from `gallery_items.act_id` and from `enquiries.act_ids`, and makes piano `sort_order` 1. It refuses to run, and changes nothing, while any booking includes the act, so it can never alter a booking's history (tested). `0001_init.sql` is unchanged; plan Appendix A shows the seed as it now ends up and says why it differs from the applied file.
  - **The offered act** is the first active act in settings order (`offeredAct` in `lib/booking-wizard.ts`). The booking page sends it as `acts: ["piano"]`; the enquiry form has no act field and sends it too. The API still takes `acts` (required for availability and bookings, optional for enquiries) and accepts only active acts, so `acts=piano` works and `acts=dj` gets 400 like any unknown act. If no act were active the booking page would show "Availability can't be loaded right now" instead of an empty calendar; Settings already refuses to switch the last act off.
  - **Old links**: `/book?acts=...` still opens the booking page (the parameter is ignored); `/mk/dj` and `/en/dj` are a real 404 and are not in the sitemap (now 12 addresses).
  - **Top bar**: "Acts" became "Пијано" / "Piano", linking to the piano page. The home page shows one act card; the hero reads "Пијано во живо за вашиот настан." / "Live piano for your event." and "Hear the piano". Texts that said "DJ and piano", "one or both acts" or "how to split the hours" are now piano-only; the `[BRACKETED]` placeholders stay (the home intro is now `[SHORT DESCRIPTION OF THE ARTIST AND THE PIANO SETS.]`). The Macedonian texts stay gender-neutral ("пијано во живо", no "пијанист"), so the home title is "Музика на пијано за свадби и настани во …", different from the piano page's "Пијано во живо за свадби и настани во …".
  - **Gallery**: the act filter is gone (with one act it would be a single chip); filters are by type of event only. Admin Gallery keeps the act field, because the piano page shows the items marked "Пијано".
  - **Admin Add gig** preselects piano while it is the only active act; the field stays so the form still works if another act is added.
  - **Colour**: the secondary accent `#E0457B` lost its act-icon role but is kept, because the site already uses it for errors and warnings (form errors, conflict and calendar warnings); plan section 15 now says so. The act icon is the piano keys in the accent colour.
  - **Adding an act later**: admin Settings can edit, reorder and switch acts off, but not add one (as before). Adding a second act would need a small Settings feature and a plan change for how clients choose it; not built, suggested here.
  - **Tests**: every test that used the removed act was rewritten for piano: buffer tests use piano with longer buffers set in settings (90/60) instead of a second act, and the midnight and clock-change cases (2027-03-27/28, 2027-10-30/31) run for piano with recomputed times. One group was deleted because its whole purpose was the removed `?acts=` preselection: "acts query parameter" (2 tests) in `tests/unit/booking-wizard.test.ts`, replaced by 2 tests of the offered act. New: the migration end state and its guard (`tests/db/migrator.test.ts`), 400 for the removed act in the availability API and enquiry checks, and in `tests/e2e/seo.spec.ts` the 404s, no links to the removed page, the old `?acts=` link, and the API refusal.
  - **Where the word is still found**: git history, the applied migrations `0001_init.sql` and `0011_piano_only.sql`, this entry and the short notes marking older decisions as superseded, and the tests that check the removed act is refused (they must name it).

- 2026-11-30, after milestone 12:
  - **Gmail as an alternative sender** (owner's instruction, 2026-12-06; plan section 3 says Resend, behind one `sendEmail()` so the provider can be swapped). Without a domain, Resend's test sender delivers only to the Resend account's own address, so clients and the second admin got nothing. When `GMAIL_USER` and `GMAIL_APP_PASSWORD` are both set, `sendEmail()` in `lib/email.ts` sends through Gmail's SMTP server (`smtp.gmail.com`, port 465, TLS) with nodemailer; otherwise Resend exactly as before. The test outbox (`EMAIL_OUTBOX_FILE`) still comes first. From is always the Gmail address, because Gmail rewrites any other; the display name comes from `EMAIL_FROM`. Spaces in the app password are removed. Errors keep only the SMTP code and status, never the server's text (it can name the recipient): a wrong app password is `auth`, everything else (refused recipient, daily limit, timeout) is `other`. Trade-offs: Gmail has no idempotency key, so a retried send can arrive twice; about 500 emails a day; mail from a personal Gmail address looks less professional than the artist's domain. nodemailer 10 (7.x had a known high-severity issue) is listed in `serverExternalPackages`, so Next loads it with Node's `require` instead of bundling it. The unit tests use a fake transport and blank the Gmail variables, so no test can send real mail.
  - **Two admins** (owner's instruction, a change to plan section 8.2, which allowed one address; the plan was updated to match on 2026-12-02). `ADMIN_EMAIL` may list several addresses separated by commas; each is trimmed and lowercased (`adminEmailList` in `lib/admin-auth.ts`). Any of them can sign in, and the per-request check accepts a session of any of them. Every address receives the artist's notifications (owner's choice of 2026-12-06; until then only the first did): `sendToAdmins` in `lib/email.ts` sends one email per address, so one refused address does not stop the others and no admin sees another's address. Each gets its own idempotency key, the base key plus 12 hex characters of the address's SHA-256, because Resend refuses a key reused for another recipient and the key must not carry the address. The sign-in link goes to the address that was typed, and the one-link-per-minute limit applies to each address separately, so one admin cannot hold back the other's link. `db:setup` creates and confirms a Supabase user for each address and still never prints them. A single address works exactly as before.

- 2026-11-24, milestone 12:
  - **Photos are shrunk in the browser before upload** (owner's instruction, fixing the Netlify body limit left from milestone 11). The admin form checks the file's type from its first bytes and its size against the limit in Settings, then draws it upright on a canvas (`createImageBitmap` with the EXIF orientation) of at most 2000 px and re-encodes it, which also drops all metadata. It tries, best first: JPEG stays JPEG at quality 0.9, 0.82, 0.72, 0.6; PNG stays PNG if it fits, else WebP (keeps transparency) at 0.9 to 0.7; WebP stays WebP; JPEG is a last resort only for images with no transparent pixels; then the same at 75 % of the size, down to about 640 px. The first result of at most **3.5 MB** is sent (`UPLOAD_BUDGET_BYTES` in `lib/upload-resize.ts`): with the form around it that is under 4.5 MB, and under Netlify's 6 MB after base64. In practice a camera photo becomes 0.3 to 1.5 MB (the 8 MB test photo: 0.48 MB). Browsers that cannot write WebP (they silently return PNG) skip those steps.
  - **The server is unchanged**: it checks the type from the content, the size limit, the pixel limit, turns the photo upright, resizes and strips all metadata exactly as before, so a photo sent any other way (or by an old browser tab) is still checked. The upload limit in Settings (default 8 MB) now applies to the file the admin chooses (checked in the browser) and again to what arrives. The signature check moved to `lib/image-type.ts`, shared by the browser and the server.
  - **"The browser cannot process this photo"**: when the browser cannot decode the file, has no canvas, or cannot get it under 3.5 MB, nothing is sent and the form says so in plain words, suggesting a current Chrome, Edge, Firefox or Safari or saving the photo as JPEG. A file that is not JPEG, PNG or WebP, or over the limit, gets the same messages as before, now without being sent. A video poster is prepared before the video is added, so a bad poster stops the whole action instead of leaving a video without it.
  - **Titles and descriptions** are in a new message namespace `Seo` (the old `Metadata` namespace and the `metaTitle`/`metaDescription` keys were removed), one pair per page, with " | " before the artist's name as in the plan's example. Piano has its own act-page texts; any other act would use a general one with its name (updated 2026-12-02, piano only). The Macedonian texts avoid words that assume the artist's gender ("пијано во живо" rather than "пијанист/пијанистка", no pronoun before the name). With a real name and area every title is at most 65 characters and every description at most 165 (unit test); with the bracketed placeholders they are longer.
  - **Service area**: one setting (the schema has one column), used in both languages. "Скопје / Skopje" gives the Macedonian form before the slash and the English one after it; while it is empty, the bracketed placeholder shows (owner's instruction). It is read on each request, so a change in Settings shows at once. If the settings cannot be read, the page still gets its title with the placeholder.
  - **x-default** points at the Macedonian page, because `/` opens Macedonian. Open Graph locales are `mk_MK` and `en_US`.
  - **Private pages** (status, review link) keep their own title and description and get `noindex` but no canonical, alternates or share tags. `X-Robots-Tag: noindex, nofollow` is sent by `next.config.ts` for `/api/*`, `/admin*`, `/mk|en/booking/*` and `/mk|en/review/*` (the admin proxy already sent it).
  - **Act pages** exist only for the plan's act (`ACT_PAGE_IDS` in `lib/seo.ts`: piano only since 2026-12-02). Any other address under `/mk/` or `/en/` is a real 404, decided before the page starts streaming; this needs `export const instant = false` on the page, which tells Next.js the page waits for its address on navigation. An act switched off in Settings shows "not found" with `noindex` (the status is 200, because the check needs the database and the page has already started streaming), and is left out of the sitemap and the home page. The page shows the act's gallery items (all of them, no filters) and up to six newest reviews of gigs that included it, with links to the gallery and reviews pages.
  - **Home act cards** now have two links: "More about the … set" (the act page, as plan section 9.1 asks) and "Book …" (the booking page; since 2026-12-02 without an act in the address).
  - **Share image**: a placeholder PNG in the site's colours with `[ARTIST NAME]` and a note to replace it, at `public/share/default.png` (made once with sharp). Act pages use the same image; the plan allows their own ("may"), which can be added later.
  - **Structured data**: `MusicGroup` rather than `Person`, because only `MusicGroup` (an organisation type) has `areaServed` on schema.org, and it is also used for solo performers. Fields: `@id`, name, URL of the home page in that language, the home page description, the share image, the area served as a `Place`, and `sameAs` with the https social links (left out while there are none). No `genre` ("piano" is not a music genre) and no rating or review markup. The text is escaped so it can never close its `<script>` tag. Left out if the settings cannot be read.
  - **Sitemap and robots.txt** are built on each request (`connection()`), so they follow `APP_URL` and the acts switched on in Settings without a new deploy. The sitemap has no `lastmod` (pages have no reliable change date), weekly change frequency (yearly for privacy) and priorities 1 (home), 0.8, 0.2 (privacy). robots.txt disallows `/mk/review/` with the slash, so the public `/mk/reviews` page stays allowed.
  - Next.js sends page metadata in the `<head>` to crawlers that do not run scripts (Facebook, WhatsApp and similar) and streams it for browsers and Googlebot, which Next.js documents as read correctly. This default was kept.
  - "Regenerate pages when their content changes" (section 22): the public pages already read the database on every request (milestones 4 to 11), so a change in admin shows at once.

- 2026-11-24, milestone 11:
  - **The upload limit and the video sites are settings** (plan section 21 marks both `[DEFAULT]`): migration `0010` (applied) adds `settings.gallery_max_upload_mb` (default 8, 1 to 20) and `settings.video_hosts` (default YouTube and Vimeo), editable in admin Settings > Галерија. Only YouTube and Vimeo can be chosen, because the site must know each site's private embed address; the database check names them. `update_admin_settings` was replaced to save them and keeps the stored values when the previous code version calls it during a deploy.
  - **Event types for the filters** are a fixed list in code (`GALLERY_EVENT_TYPES` in `lib/gallery.ts`: wedding, birthday, corporate event, private party, restaurant or bar, club, festival, other), stored as these keys, with the names in both languages in the message files (`Gallery.eventTypes`). The plan leaves the list to the artist (section 18); it needs a code change to edit, as the names must exist in both languages.
  - **Photos keep their format** (JPEG stays JPEG at quality 85, PNG stays PNG, WebP stays WebP), so transparency is kept. They are turned upright from the EXIF orientation, colours converted to sRGB, resized to at most 2000 px (never enlarged), and written with **no metadata at all**: sharp drops EXIF, XMP, IPTC, ICC and PNG text unless asked to keep them, and the code never asks. Only the first frame of an animated image is kept. Photos over 100 megapixels are refused (a guard against "decompression bombs"; a 50 MP photo is 8160 x 6120).
  - The type is checked twice from the content: the file must start with a JPEG, PNG or WebP signature, and sharp must read it as that same format. Wrong type: 415 `unsupported_type`; over the limit: 413 `file_too_large` (a body clearly over the limit is refused from its Content-Length before it is read); broken image: 400 `unreadable_image`. Stored names are 32 random hex characters plus the extension, with a one-year cache header (names never change).
  - **A published photo needs both captions**: checked in the form, by the server (400 `captions_required`) and by a database check (migration `0010`). Videos may be published without a caption (the plan's rule is for photos); their play button is then named "Video 3". Captions are trimmed, at most 200 characters.
  - **Edge case 18**: upload stores the file, then inserts the row; if the insert fails, the file is deleted and the error is reported. Delete removes the row first, then the file; if the file cannot be deleted, the item is still gone and the screen says the file stayed in storage (it is never shown, and the log names it). A new poster is stored, the row updated, then the old poster deleted.
  - **Videos**: a link is accepted in its usual forms and stored as `https://www.youtube.com/watch?v=<id>` or `https://vimeo.com/<id>[/<hash>]`. The embed is `youtube-nocookie.com/embed/<id>` or `player.vimeo.com/video/<id>?dnt=1`, created in the browser only after **Play** (no YouTube thumbnail is fetched either, as that would contact Google). The admin may upload an optional poster image for a video (the `image_path` the schema allows), processed like a photo. A video's link cannot be edited; delete and add it again.
  - **Order** is the `sort_order` number (lower first, then newest first), typed in the item's form, rather than drag and drop.
  - **New items are unpublished unless "Објави на сајтот" is ticked** (the schema's default is published, but the form always sends a value).
  - **Gallery page**: filters are toggle buttons in the browser (`aria-pressed`), not links, and the number of items shown is announced. The lightbox is a modal `<dialog>` with its own Tab focus trap, Escape and the arrow keys (wrapping round), and returns focus to the item that opened it. After **Play**, focus goes to the video area, not into the player: a YouTube or Vimeo frame keeps Escape and the arrow keys to itself, so the lightbox could otherwise not be closed from the keyboard (found by the end-to-end test); the player is the next Tab stop. Thumbnails are a 4:3 crop, with `next/image` sizes and lazy loading (the first row of the gallery page loads at once). The full photo shows in the lightbox.
  - **Home page**: the first six published items in gallery order, using the same grid and lightbox, between the act cards and the reviews. Act pages are milestone 12; `publicGallery(locale, { actId })` in `lib/gallery-data.ts` is ready for them.
  - **Images through `next/image`**: `next.config.ts` allows the project's `gallery` bucket as the only remote image source.
  - **Request size**: because `proxy.ts` runs on `/api/admin/*`, Next.js keeps a copy of each request body there and silently cuts it off at 10 MB. `experimental.proxyClientMaxBodySize` is raised to 21 MB so uploads up to the 20 MB maximum arrive whole. See also "Before launch" in PROGRESS: Netlify accepts request bodies of only about 6 MB.
  - Added `sharp` as a direct dependency (it was already installed by Next.js, same version), so a deploy does not depend on Next.js bringing it in.
  - **Privacy page**: a "Photos and videos" section; the cookie section says YouTube or Vimeo may set cookies after Play; the Supabase line mentions the gallery photos.
  - End-to-end: `tests/e2e/gallery-live.spec.ts` runs once (desktop) on the real database and bucket with generated test images (`tests/helpers/gallery-images.ts`: a JPEG with GPS in EXIF and XMP, a PNG with a text chunk, a 9 MB noise PNG, a GIF, a text file named `.jpg`) and a public YouTube test video; YouTube requests are blocked in the test browser. It records the bucket's file list first, deletes its items in admin, and in a `finally` block removes any test row and any file it stored, then checks the bucket and table are as before. Test items have order -9999, so they come first on the home page while the test runs.

- 2026-11-23, milestone 10:
  - **The enquiry form is a step of the booking page**, like the details step, not a page of its own (the plan's page list has none). "Is your date not free? Ask anyway" under the calendar is a button styled as a link; it is always there, including when availability cannot be loaded. It carries over the acts, the length and the chosen date if there is one. "Back to the calendar" keeps the wizard's choices. When the settings cannot be read at all, the page shows only the load error and no form, since the enquiry could not be stored either.
  - **Fields**: the date may be any day from today to the last bookable day (the plan's "any future date within the booking horizon"; today counts), in the artist's timezone. Acts must be offered ones, and the length one of the booking page's lengths or "Not sure yet"; the preferred start is any HH:MM. Phone is optional (5 to 40 characters when given), the message up to 2,000 characters, name and email as for bookings. Field errors come back as 400, as for bookings; the server checks date, acts and length against the settings.
  - **Honeypot and rate limit as for bookings**: a filled honeypot gets the same 201 and nothing is stored or sent; 5 enquiries per IP per hour, counted in memory and separately from bookings (`ENQUIRY_RATE_LIMIT`). When the database cannot be reached the answer is 503 and the form says it could not be sent.
  - **After sending** the form is replaced by "Question sent", which says plainly that nothing is reserved and names the email address used. The client stays on the booking page: there is no status page (edge case 17).
  - **Emails**: the client's acknowledgement (in their language) and the artist's notification (Macedonian) both say it is a question, not a booking; the client's has no link, the artist's links to `/admin/enquiries#enquiry-<id>`. Optional fields left empty show "not given". They carry idempotency keys like booking emails; a failed email is logged and does not fail the enquiry.
  - **`lib/enquiries.ts` has no booking or calendar dependency at all**, so an enquiry cannot hold time or write to Google; the integration test checks that availability, bookings and the fake calendar are unchanged after one.
  - **Admin, Прашања**: in the menu between Blocked dates and Reviews (the plan's order), with the number of new enquiries. One list, newest first. "Означи како одговорено" and "Затвори" are shown for every status the enquiry is not in, so a closed one can be reopened as answered; it never goes back to "new". Email and phone are mailto and tel links. `POST /api/admin/enquiries/[id]/status` takes `answered` or `closed`.
  - **Create gig** opens the Add gig dialog of milestone 9 inside the enquiry card, filled in with the offered acts, date, preferred start (else 20:00), length (else 2 hours), name, email, phone and language. Type of event and venue are left for the artist, as the enquiry has neither. The client's message is not copied into the gig's notes, because notes go into the Google Calendar event; it stays on the enquiry. All Add gig rules apply (bookings in the way, "Add anyway" over a blocked or busy time).
  - Saving sends `enquiryId` with `POST /api/admin/bookings`. The server refuses an unknown enquiry (400) before adding anything, and after the gig is saved sets `booking_id` and status `answered`. This second step is a separate one-row update, not part of the gig's transaction: if it fails, the gig stays, the response says `enquiryLinked: false` and the screen asks the artist to mark the enquiry answered. Once linked, the card shows the gig's code (a link to Свирки) instead of "Create gig".
  - **Task 6 of the hourly job** deletes enquiries with status closed that were **received** more than `enquiry_retention_months` ago (there is no "closed at" time). New and answered enquiries are never deleted; a gig made from one is kept (the link only points from the enquiry to the gig). The report gives a count, as enquiries have no code. Like every other `[DEFAULT]`, the 12 months is a setting: migration `0009` (applied) adds `settings.enquiry_retention_months` (1 to 120) and replaces `update_admin_settings`, keeping the stored value when an older caller does not send it. It is separate from the booking retention, because the plan lists them as two defaults.
  - **Privacy page**: now also covers enquiries (what is stored, why, how long, with the number from Settings).
  - **Contrast of the older admin error messages** (the "Before launch" item): the error messages on request cards, in the Change time and Cancel dialogs, on review cards and under Settings now use the same left-border style as the milestone 9 dialogs (`alertText`). So does the request card's "changed in Google" note, and the sidebar's "нема пристап" is now normal text with a pink underline; both were the same pink on the card colour. The "Не е ажуриран / Изменет во Google" cells of the Gigs table stay pink, because they are on the page background, where the pink is 4.9:1.
  - **`tests/e2e/admin-errors.spec.ts`** shows each of those error messages and runs axe-core with it on screen. The failures come from answering the admin API in the browser (`page.route`), so no action reaches the server; the cards need data, so it inserts a request and a gig eight months ahead, a past gig with a review and an enquiry, and deletes them at the end. Checked that it catches the old style: with the old pink text back on the review card, axe reports `color-contrast` and the test fails.
  - **Fix to the hourly job's calendar compare (task 3, milestone 7)**: the first full end-to-end run failed once because the job compared the Gigs calendar while Add gig was writing an event. Google already had the event, but its id was not yet saved on the booking, so the job flagged it "extra" ("Изменет во Google") until its next run. This could happen on the live site too. An active booking that does not point at any event yet is now skipped (unit test added). If its write never finishes, task 2 writes the event after 10 minutes and a left-over copy is flagged then. `manual-gig-live.spec.ts` now also takes turns with the tests that run the job.
  - End-to-end: `tests/e2e/enquiry-live.spec.ts` runs seven months ahead and makes its date full with a whole-day block in the database (never Google). It runs the hourly job twice at the end for task 6, taking turns with the other job tests. `tests/e2e/accessibility.spec.ts` also checks the enquiry form, empty and with its error messages, at both widths, without sending it.

- 2026-11-23, milestone 9:
  - **Add gig** is one database function, `create_manual_gig` (migration `0008`). It takes the same lock as booking creation, Change time and the hourly job, expires lapsed holds first (edge case 1: they are free; their events are deleted and their clients told, as everywhere else), and inserts the booking as `source = 'manual'`, `accepted`, `decided_at = expires_at = now`. On an overlap it returns the clashing booking's code. Only the server key may run it (checked live: the publishable key is refused, as it is for `blocked_periods`).
  - **Order of checks**: another booking in the way is checked first and answers 409 `slot_taken` with its code, with no override (edge case 13), so "Add anyway" is never offered for a gig that cannot be added. Then, unless `force`, a fresh read of the calendars plus the blocked periods over the gig's block range answers 409 `calendar_conflict` (edge case 14). The database still refuses an overlap on insert.
  - Length: 15 minutes to 24 hours in whole minutes, as for Change time. Any start minute, past dates and dates beyond the horizon are allowed (section 19). The API accepts any existing act; the form offers the active ones.
  - Email, phone and address are optional; empty fields are stored as empty (null). "Email a confirmation" without an email answers 400. No consent box, honeypot or rate limit: only the signed-in artist can send it.
  - **A gig that has already ended** gets no calendar event, and the hourly job does not create one. If it has an email and ended between 24 hours and 60 days ago, the next job run sends the client a review request (section 11, step 8). The form's help text and README say so.
  - **Confirmation email** ("Your booking is confirmed"): its own template, in the gig's language, saying "Booking code" instead of "Request code", with the status page link. Sent only when the box is ticked and there is an email. The time changed, cancelled and review emails already skip bookings without an email.
  - Add gig is a dialog on the Gigs page. The conflict warning lists the busy times only (never event titles) and suggests deleting a hand-made Google event for the same gig. Built so the enquiry's "Create gig" (milestone 10) can open it prefilled.
  - **Blocked dates**: whole days run from local midnight of the first day to local midnight after the last (23 or 25 hours on clock-change days). Without "whole days", a block is one continuous period from the start time on the first day to the end time on the last day (not a daily window). A local time skipped by the clocks is refused; a repeated one is its first occurrence.
  - Whether a block is "whole days" is not stored: a block whose two ends are both local midnight shows as whole days when edited. Blocks needed no schema change.
  - A block that has already ended is refused (most likely a wrong year); one that has started can still be saved and edited. The page lists blocks that have not ended, soonest first. Ended blocks stay in the table, which holds no client data; the plan sets no retention for them.
  - **Bookings inside a block** (edge case 15) are accepted ones and pending ones whose hold is live, compared by block range (gig plus setup and pack-down). The block is saved anyway; the API returns the list and admin shows it on the block for as long as they overlap. The bookings are never changed.
  - **Never written to Google**: `lib/blocks.ts` has no calendar dependency at all. The integration test checks that no calendar call is made; the live test checks that adding, editing and deleting a block leaves the day's Gigs calendar events unchanged.
  - The availability cache is cleared after every block change, as the plan asks. It only holds Google reads; blocks are read from the database on every request, so every server instance sees a change at once.
  - New sidebar item **Блокирани датуми**, between Gigs and Reviews (the plan's order). `sendJson` in the admin UI can now send DELETE.
  - **Contrast**: axe found that the secondary accent (`#E0457B`) as text on the card colour is 4.4:1, below 4.5:1. The new dialogs and the overlap warning use a pink left border with normal text instead (`alertText` in `components/admin/ui.ts`). Older admin error messages with the same colours are listed in PROGRESS, "Before launch".
  - End-to-end: `tests/e2e/manual-gig-live.spec.ts` runs six months ahead (the other live tests use three to five), on the real database and Gigs calendar, with emails in the outbox. It deletes its gig, event and block in a `finally` block, finding them by client name, block note and start time.

- 2026-11-23, milestone 8:
  - **Task 4 (review requests)** runs between the calendar compare and the retention task. For each due gig it first *claims* the booking (stores the token's hash and `review_requested_at`, only if it is still accepted and has had no request), then sends the email; if the email fails, the claim is undone so the next run tries again with a new link. At most 25 per run, 4 emails at a time. The email's idempotency key includes the start of the hash, so a retry with a new link is never swallowed by Resend.
  - A gig is due 24 hours after its **end** (as the plan says) and only while its link would still work: a gig that ended more than `review_link_days` ago gets no request at all, so switching the job on never mails very old clients. Manual gigs without an email are skipped (section 11, step 8).
  - **Link validity**: the token's hash matches, no review exists, now is within `review_link_days` after the gig's end (the current setting, read when the link is used), **and the booking is still accepted**. A gig cancelled after its link went out can no longer be reviewed, in line with "cancelled bookings never receive a review request".
  - Tokens are 32 random bytes as base64url (43 characters); the database stores the SHA-256 in hex. Anything that is not 43 such characters is refused without asking the database.
  - **Saving a review** is one database function, `submit_review` (migration `0007`), which checks the link again in the same transaction as the insert and locks the booking row, so two sends at once give one review. Only the server key may run it (checked live: the publishable key is refused).
  - `GET /api/review/[token]` returns the acts, start, end, event type and venue name, the display-name suggestion and when the link stops working; never contact details. `POST` answers 201, 400, 404 (link not valid), 409 (already reviewed), 429. The page itself tells "already sent" apart from "not valid", which tells the link's owner nothing new.
  - The review form has the honeypot and its own rate limit (5 per IP per hour, in memory, like bookings). It has **no consent checkbox** (the plan lists only stars, text and name); instead a line above the button says exactly what is published and that a review cannot be changed. The stars are real radio buttons (arrow keys work), with the rating in words next to them.
  - Display-name suggestion: the first word of the client's name and the first letter of the last word, upper-cased, with a full stop ("Ana P."). One-word names stay as they are. At most 60 characters.
  - The artist's "new review" email (Macedonian) shows the stars, text, display name, gig code, client name, acts, date and event type, with a link to `/admin/reviews#review-<id>`.
  - **Moderation**: Approve works on pending and hidden reviews ("Објави повторно" for hidden), Hide on pending and published ones; each sets `decided_at`. A public reply can be added to published reviews; an empty reply removes it. The sidebar shows the number of pending reviews.
  - **Public data**: `GET /api/reviews` gives each review's id, rating, text, display name, reply, event type, acts and the gig's month (`YYYY-MM`), plus count and average (one decimal). Migration `0007` adds the gig's start as a last column of the `published_reviews` view, so the month is taken in the artist's timezone (the view's `gig_month` uses UTC). Only the month is ever shown.
  - **Reviews page**: average with stars (rounded to whole stars; the number is also written out), count, cards (newest first), and the social links strip. With no reviews it says so. **Home page**: the three newest, with a link to all; the section is left out while there are none. The top bar has a Reviews link.
  - **Social links** (owner's instruction: placeholders until real links are given): the links come from admin Settings as before; while none are set, the footer and the reviews page show `[SOCIAL MEDIA LINKS]` / `[ЛИНКОВИ ДО СОЦИЈАЛНИТЕ МРЕЖИ]` instead of nothing. Footer and reviews page share one component.
  - Acts are now listed in the settings order everywhere (emails, calendar events, status and review pages), whatever order they were chosen or stored in. Before, a request naming two acts could list them in a different order in some places.
  - The review-request email gives the link's last day and time ("until Thursday, 12 August 2027 at 00:00"), since a gig ending at midnight would otherwise show a confusing date.
  - The privacy page now covers reviews (what is stored, what is published, that the artist can reply or take a review down but not change it, how long it is kept); its date is 23 November 2026.
  - `npm run review:demo -- --email <address>` creates one past accepted test gig so the owner can try the whole review flow before manual gigs exist (milestone 9). It is deleted with `npm run booking:delete`, which now also removes the review (database cascade).
  - End-to-end: `tests/e2e/review-live.spec.ts` inserts past test bookings directly into the real database (no calendar events: past gigs get none), runs the job through the route, and deletes everything in an `afterEach` hook, so the clean-up also runs when the test times out (a timed-out run during development left six test bookings, which were deleted by code). The accessibility pass now covers `/mk/reviews`, `/en/reviews` and the review page with a link that does not work; the live test checks the form, the reviews page with a review, the home page and admin Reviews.
  - The two live tests that run the hourly job (`cron-live` and `review-live`) now take turns through a lock file in `.playwright/` (`takeTurn` in `tests/e2e/helpers.ts`). In the first full run they ran at the same moment and the review test's job run deleted the milestone 7 test's old request before that test's own run could, so its check failed. A lock older than 10 minutes (a crashed run) is taken over.

- 2026-11-19, milestone 7:
  - **Hourly job, tasks 1, 2, 3 and 5** (the "done when" list). Task 4 (review requests) comes with reviews in milestone 8 and task 6 (old closed enquiries) with enquiries in milestone 10, so neither is built against features that do not exist yet.
  - The job is in `lib/cron.ts`, with every dependency injected like the other services. It runs the tasks in order (expire, retry, compare, delete); a task that fails is reported and the others still run. The route answers 200 with the report, 500 with the report when a task failed, 409 while another run works, 401 for a wrong secret and 503 when `CRON_SECRET` is missing or shorter than 32 characters (so an unset variable never leaves the route open).
  - **Secret**: sent as `Authorization: Bearer <CRON_SECRET>` and compared in constant time (both sides hashed first). The plan says "the CRON_SECRET header" without naming one; this is the usual form.
  - **No overlapping runs**: a run takes a 5-minute lease in a new table `job_runs` (migration `0006`) and releases it at the end, storing the report (codes and counts only). A run that crashes stops blocking after 5 minutes.
  - **At most 25 bookings per task and run**, so a run stays well inside Netlify's function time limit; the report says "more next run" when there were more. The Netlify function waits up to 25 seconds for the route and logs only the HTTP status.
  - **Task 1** marks lapsed holds expired in a database function (`expire_lapsed_bookings`) that takes the same lock as booking creation and Change time, so they cannot deadlock. Then, as when booking creation expires a hold (milestone 5), it deletes the event and emails "Your request has lapsed" (the existing idempotency key stops a repeat within 24 hours).
  - **Task 2** retries more than the flag: it also finishes what a server stopped halfway, found by `bookings_needing_calendar_sync`: a declined, expired or cancelled booking that still points at an event, and a pending or accepted one with no event, created over 10 minutes ago and not over yet. A pending or accepted gig that is already over gets no new event (as for manual gigs in section 19); the flag is just cleared.
  - **Task 3** reads the Gigs calendar from now to the end of the booking horizon (or the last booking, if later), deleted events included. It flags "missing" (event deleted in Google), "moved" (start or end changed; Google's times are kept) and "extra" (a second copy, or an event for a request that should not have one). Title, description and location changes are not flagged: the artist may add notes in Google. Bookings whose last write failed are left to task 2. Events whose booking no longer exists in the database (deleted by task 5, or test leftovers) are only counted, never touched. A flag is stored in a new column `bookings.calendar_mismatch` and only written when it changes, so a second run writes nothing. Accept, Change time and the retry clear it when they write the event. A Gigs calendar that refuses access triggers the banner and daily email of section 7.4.
  - **Task 5**: "more than 12 months in the past" is measured from the gig's end. The 12 months is `[DEFAULT]`, so it is a setting (`settings.retention_months`, migration `0006`, admin Settings > Резервации, 1 to 120). `update_admin_settings` was replaced to save it and keeps the old value when the previous code version calls it during a deploy. This is the only place the app deletes rows in bulk, as the plan asks; the agent's own scripts still never do.
  - **`npm run cron:hourly`** runs the job in-process with `.env.local` (no dev server, no secret needed); `--url` triggers a site through the route instead. To run the site's server code outside Next.js, it uses `tsconfig.scripts.json`, which maps `server-only` to an empty module (as Vitest already does). Next.js never reads that file.
  - **Status page** `/[locale]/booking/[code]` and `GET /api/bookings/[code]`: only the fields the plan lists, plus `answerBy` (the hold's end) while pending, which the page explains. A pending request whose hold has lapsed shows as expired before the job marks it, since its time is already free. Unknown or malformed codes get 404 from the API and a "request not found" message on the page (status 200, `noindex`). The page asks the client to get in touch at `[CONTACT EMAIL]` or `[CONTACT PHONE]` if the email is wrong (edge case 10). It is `noindex` now rather than from milestone 12.
  - **Home page**: hero, media area with the `[HERO VIDEO]` placeholder, the act cards (one, piano, since 2026-12-02) and the footer. Act descriptions come from the database (admin Settings), with a bracketed placeholder while empty. Act cards link to `/book?acts=<act>` and "Acts" in the top bar to `/#acts` until the act pages exist (milestone 12). (Superseded 2026-12-02: the card links to `/book`, and the top bar's "Piano" link to the piano page.) Gallery items, reviews and the Gallery and Reviews links are left out until milestones 11 and 8, so there are no empty sections or dead links. "NOW BOOKING <year>" uses the current year in the artist's timezone.
  - **Footer** on every public page: the year, the social links from settings (only https links; plain text with a generic external-link icon) and a link to the privacy page.
  - **No cookies on public pages**: `next-intl`'s `NEXT_LOCALE` cookie is switched off (`localeCookie: false`). With language detection off it did nothing, and now the privacy page can say the public pages set no cookies.
  - **Privacy page** covers what the site does today. It must grow with reviews (milestone 8), enquiries (10) and the gallery (11). The hold time and retention period are read from settings. It names Supabase's region, Ireland, from the database host (`eu-west-1`).
  - **Accessibility pass**: added `@axe-core/playwright` (test-only). `tests/e2e/accessibility.spec.ts` checks the home, booking, privacy and status pages and the admin login at desktop and phone width against WCAG 2.2 A/AA rules; the live admin and job tests also check the signed-in Requests and Gigs pages and a real status page. No violations were found. Added a "Skip to content" link and `id="main"` on every public page, and every public page has one `h1`.
  - End-to-end: the test server gets a random `CRON_SECRET` from `playwright.config.ts`. `tests/e2e/cron-live.spec.ts` sends its five test requests with separate `x-nf-client-connection-ip` documentation addresses (203.0.113.x), so the 5-per-hour limit is not reached while other live tests share the server; in production only Netlify sets that header.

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
  - **Settings** are saved in one transaction (`update_admin_settings`, migration `0005`) and clear the availability cache. Acts can be edited, switched off and reordered, not added or deleted (only Piano exists since 2026-12-02); at least one stays offered. Timezone is typed in and must be a real IANA zone. Social links with an empty address are dropped. The Gigs calendar may not be one of the blocking calendars (as in `calendar:set`).
  - The Gigs page lists bookings whose calendar write failed. The hourly job that retries them is milestone 7.
  - Calendar event and email work shared by booking creation and admin moved to `lib/booking-effects.ts`. Fonts moved to `app/fonts.ts`, shared by the public and admin layouts.
  - **Emails in tests** (owner's request): end-to-end tests no longer send real emails. They start their own dev server on port 3100 (never reusing a running one) with `EMAIL_OUTBOX_FILE`, which makes `sendEmail` append each email to `.playwright/email-outbox.jsonl`; the tests check recipients, subjects and text there. Production builds ignore the variable. The live booking test of milestone 5 now uses `example.com` clients. `npm run test:e2e:real-email` runs the one test that sends real emails. Against a deployed site (`E2E_BASE_URL`) the two live tests are skipped for now, because there is no outbox there; to be settled in milestone 13. (Settled in milestone 14: with `E2E_BASE_URL` set, every test that would book, email or change data is skipped, and the full booking flow is checked by hand on the live site, DEPLOYMENT.md part 6, step 5.)
  - Edge case 5: the test covers cancelling after the gig date. Its second half (no review request) needs the scheduled job and reviews (milestones 7 and 8); the test already checks that no review request was recorded.

- 2026-11-18, milestone 5:
  - Steps 4 and 5 of `POST /api/bookings` run in one database function, `create_booking_request` (migration `0003`). The server reaches the database only through the Supabase API, where a function is the way to run several statements in one transaction. It expires lapsed holds, inserts the booking and its acts, and turns an overlap (23P01) into "duplicate" or "slot taken". Only the server key may run it: the publishable key gets "permission denied" (checked against the real project).
  - Migration `0004` makes booking inserts take turns with a transaction-level advisory lock. The two-browser test showed two simultaneous inserts for the same time can deadlock on the overlap constraint; Postgres then cancels one with "deadlock detected" instead of the overlap error, and that client got 503 instead of 409. With the lock, 5 of 5 races on the real database gave one booking and one "slot taken", and 3 of 3 identical double sends gave one booking and the same code twice. `0003` was already applied, so the fix is a new file.
  - When booking creation expires lapsed holds (edge case 1), it also does what expiry means in section 5: deletes their Gigs calendar events and emails their clients "Your request has lapsed" with a link to book again. The scheduled job (milestone 7) will not see them again. A failed event delete sets `calendar_sync_failed`.
  - The same request sent twice in a row (edge case 8): the fresh availability check already sees the first copy and would answer 409. So when the time is taken, the server first looks for a pending booking with the same email (any letter case), start and end, created in the last 2 minutes, and returns its code. Requests that cross in flight are matched inside the database function.
  - The fresh availability check looks at the start's local date and the day before, because a gig starting after midnight belongs to the evening before.
  - If the calendar or database cannot be read during booking, the answer is 503 `{ "error": "booking_unavailable" }`. The form then shows "Your request could not be sent".
  - The calendar event and both emails are sent before the answer goes back, because serverless hosts may stop work once the response is sent. They run in parallel (about 1.5 seconds in total). None of them can fail the request.
  - Rate limit: 5 requests per IP per hour, counted in the server's memory, so each server instance counts separately and a restart starts from zero. Every request after the honeypot counts, including invalid ones. Honeypot hits get the fake success and are not counted. The IP comes from Netlify's `x-nf-client-connection-ip`, else the first `x-forwarded-for` entry. The limit is a named constant in `lib/rate-limit.ts`, not a setting: it is not in section 4 or in the database schema. A limit shared between instances would need a new table; to be revisited in milestone 13. (Done in milestone 14: every limit is counted in the database, migration `0013`.)
  - Booking codes use 31 characters (`2`–`9` and `A`–`Z` without `I`, `L`, `O`), drawn with `crypto.randomInt`. If a code already exists (about 1 in 10^14), the server tries a new one, up to 3 times.
  - Resend is called with `fetch`, no Resend package. Each email carries an `Idempotency-Key` (booking id and purpose), so a retry within 24 hours cannot send it twice.
  - Email wording is in the message files under `Emails`. Dates use the month and weekday names from `Calendar`. Every email has a plain-text and an HTML version, and the HTML escapes everything the client typed.
  - The client's "request received" email gives the request code, the gig summary, a line that this is a request and not yet a confirmed booking, the latest time to expect an answer (the hold's `expires_at`), and the status page link. The artist's email (always Macedonian) adds the client's email, phone, venue address, guest count and notes.
  - The admin link in emails and calendar events is `APP_URL/admin#booking-<code>`; the admin requests page (milestone 6) will scroll to that card.
  - Gigs calendar event: title `PENDING · Пијано · <event type>`, with act names in Macedonian (the artist's language) and "PENDING" as in the plan. The description holds the booking code, client name, phone, guests, notes and the admin link, with Macedonian labels. Location is "venue name, venue address". It is created in the artist's timezone, with no guests and no notifications.
  - Server log lines name only what failed and the booking code, never names, emails or phone numbers. When Resend refuses a recipient because the domain is not verified, the log says so in those words.
  - The status page `/[locale]/booking/[code]` and `GET /api/bookings/[code]` are milestone 7. Until then, after a successful request the browser moves to that address and shows the "page not found" screen.
  - `npm run email:check` sends one test email to each `ADMIN_EMAIL` address. `npm run booking:delete -- <CODE>` deletes one test booking by code, with any Gigs calendar event carrying its `bookingId`. It refuses to run if the Gigs calendar is also a blocking calendar.
  - The live end-to-end test (`tests/e2e/booking-live.spec.ts`) runs once (desktop project), three months ahead. Both clients use `ADMIN_EMAIL`, because Resend's test mode refuses every other address, `+tag` variants included. To be two clients rather than one client sending twice, the second browser (phone width, English) asks for the same date and start 30 minutes shorter, so the gigs overlap completely. At the end, the test deletes every booking it created, found by its own client names, your address and the time it started, one code at a time.
  - Integration tests with PGlite run on one connection, so they cannot show a real deadlock. A two-connection race test runs when `TEST_DATABASE_URL` is set and is skipped otherwise. Another test checks that the function takes the lock.

- 2026-11-18, milestone 4:
  - The booking page is `/mk/book` and `/en/book`. Its heading renders at once; the wizard streams in after the settings are read from the database on each request (no caching, so changes in admin show straight away). If the settings cannot be read, the page shows "Availability can't be loaded right now".
  - The page receives only what the wizard needs: active acts and their names, allowed lengths, the first and last bookable date and the timezone (`PublicBookingConfig` in `lib/booking-wizard.ts`). No calendar IDs, buffers or busy times.
  - `POST /api/bookings` is built in milestone 5 and the status page in milestone 7. Until then, sending the form on the real site shows "Your request could not be sent". The end-to-end test answers that one request itself and checks the data the page sends and the move to `/mk/booking/<code>`; dates and times in the test come from the real availability endpoint.
  - The request body's checks are in `lib/booking-request.ts` (Zod), shared by the form now and the API in milestone 5. The email must look like a real address (stricter than the database's `a@b` check); guests are a whole number up to 100,000; length at most 24 hours. Limits on names, venue and notes match the database.
  - With no `?acts=` parameter, no act is chosen and the calendar asks the visitor to choose one first. Unknown act names in `?acts=` are ignored. (Superseded 2026-12-02: piano only, there is no act choice and the book page ignores `?acts=`.)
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

Also: the list of event types used as gallery filters (wedding, birthday, corporate event, private party, restaurant or bar, club, festival, other), how long declined, lapsed and cancelled requests are kept (default 12 months), how long closed enquiries are kept (default 12 months), whether confirmed gigs should ever be deleted, and the privacy page points above ("Privacy page: points to confirm").
