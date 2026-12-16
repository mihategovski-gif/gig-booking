# Deploying the booking site

Every step to put the site online: the database, Google Calendar, email, the code on GitHub, hosting on Netlify, the hourly job, admin sign-in, and a domain later. At the end there is a checklist for after the first deploy, how later updates work, how to undo a bad deploy, and what to do when something goes wrong.

Work through it in order. Each part says what you need from the one before. Facts about Netlify and Supabase were checked against their documentation on 2026-12-06; their dashboards change from time to time, so a button may be named slightly differently.

## What runs where

| Part | Service | What it does | Cost to start |
| --- | --- | --- | --- |
| Website, APIs, admin | **Netlify** | Builds the Next.js app from GitHub and runs it. Pages and API routes run as Netlify Functions (up to 60 seconds each) | Free plan |
| Hourly job | **Netlify** scheduled function (`netlify/functions/hourly.mts`) | Every hour calls `POST /api/cron/hourly` on the site, which expires lapsed requests, retries calendar writes, sends review requests and deletes old data | Included |
| Database, admin sign-in, photo storage | **Supabase** | PostgreSQL with every table, the admin users, the public `gallery` bucket | Free plan (pauses when idle, see part 1) |
| Calendar | **Google Calendar API**, through a service account | Reads the artist's busy times; writes gigs to the Gigs calendar | Free |
| Email to clients and admins | **Gmail** (now) or **Resend** (once you have a domain) | Request received, accepted, declined, reminders, admin notifications | Free |
| Admin sign-in links | **Supabase Auth** emails | The magic link that lets an admin in | Free |
| Code | **GitHub** | Netlify deploys every push to the main branch | Free |
| Domain | Any registrar | Optional; the site works on `your-site.netlify.app` until then | About €10–20 a year |

## Before you start

You need:

- the project working on your computer (`npm run dev` opens the site, `npm test` passes);
- accounts at GitHub, Netlify, Supabase and Google (you already have Supabase and Google from the build);
- these decisions:
  1. **Which database the live site uses** (part 1). Recommended: a new Supabase project, so the live site starts clean.
  2. **How email is sent** (part 3): Gmail now, Resend once you have a domain.
  3. **The artist's address in `ADMIN_EMAIL`**, listed with yours, so both get the notifications.

Never put a value from `.env.local` in a file you commit, in a chat or in a screenshot. The values only go in `.env.local` on your computer and in Netlify's environment variables.

---

## Part 1: Database (Supabase)

### 1.1 Choose: a new project or the current one

The project you used while building holds test bookings, test reviews and test enquiries. The automated end-to-end tests create and delete data in it, and they run the hourly job, which on a live site would send real clients' emails into a test file.

- **Recommended: a new Supabase project for the live site.** It starts empty. Keep the current one for development and testing: `.env.local` keeps pointing at it, and Netlify points at the new one.
- **Or keep the current project.** Then before launch, delete the test data (ask the agent for a script that removes test bookings, reviews and enquiries, and remove the test events from the Gigs calendar), and **stop running `npm run test:e2e` against it** from the day real clients book.

The rest of this part sets up a new project. If you keep the current one, skip to 1.4.

### 1.2 Create the project

1. https://supabase.com/dashboard > **New project**. Organization: yours. Name: for example `gig-booking-live`.
2. Database password: press **Generate a password** and save it in your password manager. You need it once, for the connection string.
3. Region: the one closest to the artist's clients (for North Macedonia: **Central EU (Frankfurt)**).
4. Plan: Free is enough to start. On the Free plan Supabase **pauses a project that has been inactive** and you restore it from the dashboard; its docs do not say exactly how long or what counts as activity. The hourly job reads the database every hour, which should keep it active, but only the Pro plan guarantees no pausing.
5. Wait until the project says it is ready.

### 1.3 Turn off public sign-ups

Authentication > **Sign In / Providers** (or Authentication > Settings) > turn off **Allow new users to sign up**. Save. The site creates its admin users itself and must never let anyone else register.

### 1.4 Collect the four values

| Value | Where in Supabase | Used as |
| --- | --- | --- |
| Project URL | Project Settings > Data API (or the **Connect** button) | `NEXT_PUBLIC_SUPABASE_URL` |
| Publishable key (`sb_publishable_...`) | Project Settings > **API Keys** | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` |
| Secret key (`sb_secret_...`) | Project Settings > **API Keys** > Secret keys | `SUPABASE_SECRET_KEY`. Full access: never in the browser, never shared |
| Connection string | **Connect** button > Connection string > **Session pooler** > URI | `DATABASE_URL` |

For `DATABASE_URL` use the **Session pooler** string (host `aws-…pooler.supabase.com`, port **5432**, user `postgres.<project-ref>`). Netlify's build servers may have no IPv6, and Supabase's direct connection (`db.<ref>.supabase.co`) is IPv6 only on the Free and Pro plans; the session pooler works over IPv4. Do not use port 6543 (transaction pooler): migrations need a normal session. Replace `[YOUR-PASSWORD]` with the database password; if it contains `@ : / # ?` or spaces, they must be URL-encoded (for example `@` becomes `%40`).

### 1.5 Create the tables, admin users and storage

Run the setup **once from your computer** against the live project, so it creates the tables, one admin user per `ADMIN_EMAIL` address and the `gallery` bucket:

1. Copy `.env.local` to a file outside the project folder as a backup.
2. In `.env.local`, temporarily replace the four Supabase values with the live project's values, and set `ADMIN_EMAIL` to the live admin addresses, the artist's included (for example `leospaseski@gmail.com,your.address@gmail.com`).
3. Run:
   ```
   npm run db:setup
   ```
   It prints the database host (check it is the live project's), applies all migrations (`0001` to `0013`), creates the admin users by position ("admin user 1 of 2"), creates the `gallery` bucket and checks the seed data. Run it a second time: it should change nothing.
4. Put your development values back in `.env.local` (from the backup), so local work and tests never touch the live database.
5. **Check it before anything else:** run `npm run db:status`. The host it prints must be your **development** project's again. If it still shows the live one, stop: `npm test` is safe, but `npm run test:e2e` would create test bookings, run the hourly job and send emails on the live database.

Later deploys apply new migrations by themselves (the build runs `npm run db:migrate`). `db:setup` is needed again only when you add an admin address.

### 1.6 Settings for the live site

Sign in to admin once the site is online (part 6) and fill in **Settings**: service area, act description, contact email and phone, social links, the Gigs calendar and blocking calendars, bookable hours. The live project starts with the defaults, not what you set in development.

---

## Part 2: Google Calendar

The service account from the build (BUILD_GUIDE step 3) works for the live site too. Nothing new to create.

1. Check that both calendars are still shared with the service account's address (the `client_email` in the JSON key file):
   - the artist's own calendar(s): **See only free/busy (hide details)**;
   - the Gigs calendar: **Make changes to events**.
2. In the live site's admin Settings, enter the same calendar IDs as in development.
3. For Netlify you need two values from the JSON key file:
   - `GOOGLE_SERVICE_ACCOUNT_EMAIL`: the `client_email`;
   - `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`: the `private_key`, from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----\n`, **exactly as in the file, with every `\n` kept as the two characters backslash and n**. The site turns them into line breaks. Surrounding double quotes are fine either way. Do not let an editor "fix" the line breaks.

If you ever need a new key: Google Cloud Console > IAM & Admin > Service Accounts > the account > Keys > Add key > JSON; update the variable on Netlify, redeploy, then delete the old key there.

---

## Part 3: Email from the site

The site sends every email through one function. It uses **Gmail** when `GMAIL_USER` and `GMAIL_APP_PASSWORD` are both set, otherwise **Resend**.

### 3A. Gmail (no domain needed): use this now

Without a verified domain, Resend delivers only to the Resend account's own address, so clients and the second admin get nothing. Gmail delivers to everyone.

1. Choose the account to send from. Recommended: **a new Gmail account just for bookings** (for example `artistname.bookings@gmail.com`). Clients see it as the sender, and Gmail files mail an account sends to itself under Sent, not in the inbox, so an admin who is also the sender would not see their notifications in the inbox.
2. In that account: Google Account > **Security** > turn on **2-Step Verification**.
3. Open https://myaccount.google.com/apppasswords, create an app password named `gig-booking`, copy the 16 letters.
4. You will set on Netlify (part 5): `GMAIL_USER` = the address, `GMAIL_APP_PASSWORD` = the 16 letters (spaces are fine). Set `EMAIL_FROM` to the name to show, for example `Bookings <x@x>`: with Gmail only the name part is used.
5. Test locally first: put the same two lines in `.env.local`, restart `npm run dev`, run `npm run email:check`. Every admin line must say `OK Gmail accepted`.

Limits: about 500 emails a day; the sender is a Gmail address; if the site retries a send, the email can arrive twice.

### 3B. Resend with your own domain: later

Once you have a domain (part 8):

1. https://resend.com > Domains > **Add domain**, add the DNS records it lists at your registrar, wait for **Verified**.
2. Resend > API Keys > create a key with **Sending access** (`re_...`).
3. On Netlify: `RESEND_API_KEY` = the key, `EMAIL_FROM` = an address on the domain, for example `Bookings <bookings@yourdomain.mk>`.
4. **Delete** `GMAIL_USER` and `GMAIL_APP_PASSWORD` on Netlify (while they are set, Gmail is used). Redeploy.
5. `npm run email:check` locally with the same values must say `OK Resend accepted` for every admin.

### 3C. Client emails show the contact details

Every client email carries the contact email from admin Settings as Reply-To. Set it (part 1.6) to an address the artist reads. Admin warns if it is an admin address, because clients will see it.

---

## Part 4: Admin sign-in emails (Supabase Auth)

The sign-in link is sent by **Supabase**, not by the site. Supabase's built-in sender **only delivers to members of your Supabase organization's team**, at about 2 emails an hour. So with the defaults, an admin who is not on your Supabase team (for example the artist) never gets a sign-in link.

Choose one:

- **Invite the artist to the Supabase team**: Supabase dashboard > your organization > **Team** > Invite (role: Read-only is enough). Quick, but still 2 links an hour for everyone together.
- **Recommended: send Supabase's emails through your own mail account** (custom SMTP). Authentication > **Emails** > **SMTP Settings** > Enable custom SMTP:
  - With Gmail (the account from 3A): host `smtp.gmail.com`, port `465`, username = the Gmail address, password = the app password, sender email = the same Gmail address, sender name = the artist's name. Supabase's docs do not list Gmail among their examples; it is ordinary SMTP and should work. Test it straight away (step 5 of part 6).
  - With Resend (after 3B): host `smtp.resend.com`, port `465`, username `resend`, password = the Resend API key, sender = an address on the verified domain.
  - Then Authentication > **Rate Limits** > raise "Rate limit for sending emails" if needed (it becomes 30 an hour with custom SMTP).

Then set where sign-in links lead: Authentication > **URL Configuration**:

- **Site URL**: the live address, for example `https://your-site.netlify.app` (later your domain).
- **Redirect URLs**: add `https://your-site.netlify.app/**` (later also `https://yourdomain.mk/**`). If the same project is also used locally, add `http://localhost:3000/**`.

Without this, sign-in links open `localhost` or are refused.

---

## Part 5: Code on GitHub, site on Netlify

### 5.1 Push the code

1. Check that secrets are not in Git: `git status` must not list `.env.local`, and `git check-ignore .env.local` must print `.env.local`.
2. Commit your work and push to a **private** GitHub repository (`git push`).

### 5.2 Create the site

1. https://app.netlify.com > **Add new project** > **Import an existing project** > GitHub > pick the repository.
2. Netlify recognises Next.js and installs its adapter itself. Build settings come from `netlify.toml` in the repository: build command `npm run build` (applies new migrations, then builds), publish directory `.next`, Node.js 24, functions in `netlify/functions`. Leave them as they are.
3. **Before the first deploy**, open **Site configuration > Environment variables** and add the variables in 5.3. (If it already deployed without them, the build fails at "DATABASE_URL is missing": add them, then Deploys > Trigger deploy.)

### 5.3 Environment variables on Netlify

Add each with **Add a variable**, same value for all deploy contexts unless noted. Mark the secret ones as secret if your plan offers it.

| Name | Value | Secret | Needed |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Live project URL (1.4) | No | Build and runtime |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Live publishable key (1.4) | No | Build and runtime |
| `SUPABASE_SECRET_KEY` | Live secret key (1.4) | **Yes** | Runtime |
| `DATABASE_URL` | Live **session pooler** connection string (1.4) | **Yes** | Build only (migrations). The site never reads it while serving requests |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | `client_email` (part 2) | No | Runtime |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | `private_key`, with the `\n` kept (part 2) | **Yes** | Runtime |
| `GMAIL_USER` | The sending Gmail address (3A) | No | Runtime. Remove when you switch to Resend |
| `GMAIL_APP_PASSWORD` | The app password (3A) | **Yes** | Runtime. Remove when you switch to Resend |
| `RESEND_API_KEY` | Resend key (3B), or leave empty while using Gmail | **Yes** | Runtime |
| `EMAIL_FROM` | `Bookings <x@x>` with Gmail; `Bookings <bookings@yourdomain.mk>` with Resend | No | Runtime |
| `ADMIN_EMAIL` | The admin addresses, comma-separated, the artist's included | No (but private) | Runtime |
| `APP_URL` | `https://your-site.netlify.app` (no trailing slash); your domain later | No | Build and runtime. Links in emails, canonical links, sitemap, share tags, the hourly job's target |
| `CRON_SECRET` | A new random value (below) | **Yes** | Runtime (route and scheduled function) |

Make `CRON_SECRET` on your computer (at least 32 characters; this gives 43):

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Use a different one from development. Put the same value in `.env.local` only if you want `npm run cron:hourly -- --url https://your-site.netlify.app` to trigger the live job.

**Do not set** on Netlify: `TEST_DATABASE_URL`, `EMAIL_OUTBOX_FILE` and `RATE_LIMITS_IN_MEMORY` (test settings; a production build ignores both anyway), `E2E_BASE_URL`.

Sizes: Netlify allows 5,000 characters per value; the Google key is about 1,700. Netlify also says values used by functions must fit AWS's limits for environment variables (AWS Lambda allows about 4 KB in total per function; Netlify's page does not give the number). All runtime variables here come to about 2.5 KB.

### 5.4 Deploy

1. Deploys > **Trigger deploy** > Deploy site. The log shows `Applying 0001...` to `0013...` (or "0 applied" if part 1.5 already did it), then the Next.js build.
2. Open the address Netlify shows (`https://<name>.netlify.app`). To choose a nicer name: Site configuration > **Change site name**.
3. If `APP_URL` does not match that address exactly, correct it and deploy again: emails, the sitemap and the hourly job use it.

A log line like `page metadata: settings unavailable ... During prerendering, fetch() rejects` is expected: it comes from Next.js preparing the page shell, and titles are made again for each visitor from the live settings.

---

## Part 6: First checks on the live site

Do these right after the first deploy.

1. **Pages**: open `/mk`, `/en`, `/en/book`, `/en/piano`, `/en/gallery`, `/en/reviews`, `/sitemap.xml`, `/robots.txt`. The booking page shows free dates (if it says availability can't be loaded, check part 2 and the Google variables).
2. **Hourly job**: Netlify > **Logs & metrics > Functions** (or Functions) > `hourly` > **Run now**. Its log must say `hourly: job answered HTTP 200`. It runs only on the published production deploy, never on previews. From your computer, with the live `CRON_SECRET` in `.env.local`: `npm run cron:hourly -- --url https://your-site.netlify.app` prints the report.
3. **Admin sign-in, both admins**: each opens `/admin/login`, types their address, opens the link in the same browser. If no link arrives, see part 4.
4. **Settings**: fill them in (part 1.6), including the calendars. Save.
5. **A full booking, with real emails** (use your own address as the client):
   1. Book a time on `/en/book`. You get "Your request has been received"; every admin gets "Ново барање".
   2. The request is on the Gigs calendar as `PENDING · ...`.
   3. Accept it in admin Requests. You get "Your booking is confirmed"; the calendar event loses `PENDING`.
   4. On the status page press **Cancel or change**, open the emailed link, move the gig to another free time: you and every admin get an email, the calendar event moves.
   5. Cancel it from the same page: you and every admin get an email, the event is deleted, the time is free again. Leave the cancelled booking; the hourly job deletes it after the retention period.
6. **Automated checks that are safe on a live site** (from your computer). In PowerShell:
   ```
   $env:E2E_BASE_URL="https://your-site.netlify.app"; npm run test:e2e; Remove-Item Env:E2E_BASE_URL
   ```
   In Git Bash: `E2E_BASE_URL=https://your-site.netlify.app npm run test:e2e`.
   With `E2E_BASE_URL` set, every test that would book, email or change data is skipped; pages, accessibility, search visibility and admin access are checked. The full booking flow is step 5.

---

## Part 7: Before real clients use it

From `PROGRESS.md` "Before launch":

- Replace every `[BRACKETED]` placeholder with the artist's real content, and answer the privacy page questions (README, "Privacy page: points to confirm").
- A Macedonian native speaker checks the texts.
- Service area, act description, social links in admin Settings.
- Real gallery photos and videos, with captions in both languages.
- A real 1200 × 630 share image in `public/share/default.png`.
- Decide how long confirmed gigs are kept.
- After launch: check share previews (https://www.opengraph.xyz/), verify the site in Google Search Console and submit `https://.../sitemap.xml`, create the Google Business Profile.
- If you kept the development database (1.1): stop running `npm run test:e2e` against it.

---

## Part 8: Your own domain (later)

1. Buy the domain from any registrar.
2. Netlify > **Domain management** > Add a domain; follow its DNS instructions. Netlify issues the https certificate itself.
3. Update `APP_URL` on Netlify to `https://yourdomain.mk` and redeploy.
4. Supabase > Authentication > URL Configuration: Site URL = the domain; add `https://yourdomain.mk/**` to Redirect URLs.
5. Email: switch to Resend (3B), and Supabase's custom SMTP to Resend (part 4).
6. Google Search Console: add the new domain and submit its sitemap.

---

## Every later update

- **Deploy**: run the tests locally (`npm test`, `npm run lint`, `npm run typecheck`), then `git push` to the main branch. Netlify builds and publishes within a few minutes; the build applies any new migration first.
- **Database changes** only ever go in a new numbered migration file, applied by the build or by `npm run db:migrate`. Never edit an applied one.
- **New admin**: add the address to `ADMIN_EMAIL` on Netlify (and redeploy), run `npm run db:setup` with the live values (part 1.5), and make sure they can receive sign-in links (part 4).

### Undo a bad deploy

Netlify > **Deploys** > open the last good deploy > **Publish deploy**. The site switches back at once.

Database migrations are **not** undone. They only add things, and the ones that changed a database function kept it working for the code before them (README "Decisions"), so publishing the previous deploy has been safe so far. Before relying on that for a new migration, check that it holds; if it cannot, fix forward with a new migration instead.

### If a key may have leaked

Create a new one at the service, replace it on Netlify, redeploy, then delete the old one:

| Key | Where to make a new one |
| --- | --- |
| `SUPABASE_SECRET_KEY` | Supabase > Project Settings > API Keys (create a new secret key, then delete the old). Rate-limit counts start again; nothing else changes |
| Database password (`DATABASE_URL`) | Supabase > Project Settings > Database > Reset database password |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | Google Cloud > Service Accounts > Keys |
| `GMAIL_APP_PASSWORD` | https://myaccount.google.com/apppasswords (delete the old one) |
| `RESEND_API_KEY` | Resend > API Keys |
| `CRON_SECRET` | Make a new one (5.3) |

---

## When something goes wrong

| What you see | Likely cause | What to do |
| --- | --- | --- |
| Build fails: `DATABASE_URL is missing` | Variable not set on Netlify | 5.3, then Trigger deploy |
| Build fails connecting to the database (timeout, `ENETUNREACH`) | Direct connection string (IPv6) or wrong password | Use the **session pooler** string (1.4); URL-encode special characters in the password |
| "Availability can't be loaded" on every date | Google variables wrong, calendars not shared, or calendar IDs missing in live Settings | Part 2; admin shows a banner when calendar access is lost, and every admin gets an email |
| An error mentioning the private key or `DECODER` | The `\n` in the Google key were changed | Paste `private_key` again exactly as in the JSON file |
| Nobody gets the site's emails | Gmail or Resend variables missing or wrong | Netlify function logs show `email (...): not sent (auth)` or similar; run `npm run email:check` with the same values |
| Only one admin gets emails, clients get nothing | Resend without a verified domain | Use Gmail (3A) or verify the domain (3B) |
| A Gmail address gets nothing from the site | It is the sending account itself | Look under Sent / All Mail, or use a separate sending account (3A) |
| An admin never gets a sign-in link | Supabase's built-in sender: team members only | Part 4: custom SMTP or invite them to the team |
| Sign-in link opens `localhost` or says it is not allowed | Supabase Site URL / Redirect URLs | Part 4, URL Configuration |
| Hourly job never runs | Not the published production deploy, or `APP_URL` / `CRON_SECRET` missing | Function log says which; scheduled functions do not run on previews |
| Hourly job answers 401 | `CRON_SECRET` differs between the route and the function | Same variable for both; redeploy after changing it |
| Hourly job answers 503 | `CRON_SECRET` empty or shorter than 32 characters | Make a new one (5.3) |
| Too many "rate limit (...): could not be checked" lines in the logs | The database is unreachable or paused | Check the Supabase project is running (Free plan pausing, 1.2) |
| The site is down after a deploy | A bad build was published | "Undo a bad deploy" above |
