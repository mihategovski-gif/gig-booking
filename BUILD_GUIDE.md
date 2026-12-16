# Build guide

For the owner. This takes you from this folder to a live booking site in seven steps: you set up the tools and accounts, your coding agent writes the code from `IMPLEMENTATION_PLAN.md`, and you check each milestone before it moves on. Expect about an hour of setup, then 15 to 25 hours of supervised building across the 14 milestones.

Track where you are in `PROGRESS.md`.

## What you need

| What | Why | Cost |
| --- | --- | --- |
| Node.js (current LTS) | Runs the app and its tools on your computer | Free |
| Git | Saves versions of the code and sends it to GitHub | Free |
| IntelliJ IDEA | Where you open the project and run the agent | What you already have |
| A coding agent | Writes the code from the plan | Your existing subscription |
| GitHub account | Stores the code; Netlify deploys from it | Free |
| Supabase account | Database, admin login, photo storage | Free to start; $25 a month for no pausing |
| Google account | Your calendar, plus a Google Cloud project for calendar access | Free |
| Resend account | Sends the emails | Free up to 3,000 emails a month |
| Netlify account | Hosts the live site | Free |
| Domain name | Site address and email sender address | Roughly €10–30 a year (estimate) |

Turn on two-step verification for your email, GitHub, Supabase, Netlify and Google accounts before you start. Your admin login is only as safe as these.

## Step 1: Set up your computer

1. Install Node.js (LTS) from nodejs.org with the default options.
2. Install Git from git-scm.com with the default options.
3. Open this folder in IntelliJ: File, Open, select the `gig-booking` folder. If asked, trust the project.
4. Open the terminal (View, Tool Windows, Terminal) and check that each of these prints a version number:

   ```
   node -v
   npm -v
   git --version
   ```

5. Tell Git who you are (once per computer) and start version control in this folder:

   ```
   git config --global user.name "Your Name"
   git config --global user.email "you@example.com"
   git init -b main
   ```

6. Start your agent with this folder as its working directory.

If IntelliJ does not highlight `.tsx` files, the project still builds and runs.

## Step 2: Create the accounts and collect the keys

Menu names in these dashboards change from time to time. If one differs, look for the nearest match.

### GitHub

Create an account and a new **private** repository named `gig-booking`. Leave it empty: no README, no licence.

### Supabase

1. Create an account and a new project in a European region. Save the database password.
2. Settings, API Keys: note the **project URL**, the **publishable key** (`sb_publishable_...`) and the **secret key** (`sb_secret_...`). Do not use the older `anon` and `service_role` keys; Supabase is retiring them.
3. Press **Connect** at the top of the dashboard, open the connection string section, and copy the **Session pooler** string in URI form. Replace `[YOUR-PASSWORD]` with your database password. This becomes `DATABASE_URL`.
4. Authentication: turn **off** "Allow new users to sign up". This is the one database setting you change by hand.
5. Authentication, URL Configuration: set the Site URL to `http://localhost:3000` for now.

You do not run any SQL yourself. In milestone 1 the agent builds a setup command, `npm run db:setup`, which creates the nine tables, your admin user and the photo storage bucket. It is safe to run again at any time, and `npm run db:status` shows what has been applied.

Supabase's built-in email sender is, as far as I know, heavily rate limited and only delivers to addresses in your Supabase team. Easiest: make your admin email the same one you signed up to Supabase with. Otherwise connect Resend as custom SMTP in the Authentication settings.

### Resend

Create an account and an API key. Until you verify your own domain (step 6), expect it to deliver only to your own account address. That is enough for testing.

### Netlify

Create an account by signing in with GitHub. You use it in step 6.

### Your `.env.local` file

Copy `.env.example` to a new file named `.env.local` and fill in every value. The comments in the file say where each one comes from. Type the values in yourself; do not paste secrets into a chat with the agent.

`.env.local` is already listed in `.gitignore`, so Git will not upload it. Never remove that line.

## Step 3: Connect Google Calendar

The app uses a "service account": a robot Google user that you share your calendars with. You can leave this until just before milestone 3.

1. In Google Calendar, add a new calendar named "Gigs".
2. At console.cloud.google.com, create a project and enable the **Google Calendar API** (APIs and Services, Library).
3. IAM and Admin, Service Accounts, Create. It needs no roles. Open it, then Keys, Add key, Create new key, JSON. A file downloads. Keep it **outside** this folder.
4. Copy two values from that file into `.env.local`:
   - `client_email` goes in `GOOGLE_SERVICE_ACCOUNT_EMAIL`.
   - `private_key` goes in `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, exactly as it is, including every `\n`, inside the double quotes.
5. Gigs calendar, Settings and sharing, Share with specific people: add the service account's email with **Make changes to events**.
6. Your personal calendar, same place: add it with **See only free/busy**. Repeat for any other calendar that should block bookings.
7. Note each calendar's ID (Settings and sharing, Integrate calendar). Your main calendar's ID is usually your Gmail address; the Gigs calendar's ends in `@group.calendar.google.com`. Give them to the agent to seed until the admin settings screen exists (milestone 6).

Two habits from now on:

- All-day events are usually created as "Free". Set one to "Busy" if it should block that date.
- From milestone 9, add phone bookings through the app's admin, not by typing them into the Gigs calendar.

## Step 4: Brief the agent

Give it one milestone at a time and make it stop after each.

First message:

```
Read AGENTS.md and IMPLEMENTATION_PLAN.md from start to finish before
doing anything.

Work on milestone 1 only. Before writing any code:
1. Tell me what you will create in this milestone.
2. Check that Node.js and Git are installed and tell me the versions.
3. Check whether .env.local exists and which variable names from
   .env.example are missing or empty in it. Never print, log or commit
   the values in that file.
4. List anything else you need from me.

Then wait for my go-ahead.

Once I confirm: build the database scripts from the plan's "Database
automation" section first, then run npm run db:setup yourself to create
the tables, my admin user and the storage bucket. Run it a second time
to prove it changes nothing. Never drop or reset anything in that
database. Keep every existing file in this folder. When milestone 1 is
finished, show me its "done when" check passing, tick it in PROGRESS.md,
fill in the Commands section of AGENTS.md, commit the work, and stop.
Do not start milestone 2.
```

Every later milestone:

```
Milestone N is approved. Now do milestone N+1 only, following
IMPLEMENTATION_PLAN.md. Run all existing tests when you finish and show
me the results and this milestone's "done when" check. Add any decision
you made on your own to the Decisions list in README.md. Tick the
milestone in PROGRESS.md, commit and stop.
```

When something is wrong:

```
This does not match the plan: [what you saw, and what you expected].
Find the cause, fix it, add a test that would have caught it, and show
me the test passing. Do not change anything unrelated.
```

Working rules:

- One milestone per sitting. Start a fresh agent session for each and have it re-read the plan.
- After each approved milestone, write the date in the "Owner approved" column of `PROGRESS.md` and push to GitHub. Connect the folder to your repository once, after milestone 1:

  ```
  git remote add origin https://github.com/YOUR-NAME/gig-booking.git
  git push -u origin main
  ```

- Never approve on the agent's word alone. Do the check in step 5 yourself.
- Do not let it skip ahead or add things outside the plan. If the plan should change, change the plan file first.

Running the site on your computer (from milestone 1 on):

```
npm install
npm run dev
```

Then open `http://localhost:3000/mk`. Stop it with Ctrl+C. Run the tests with `npm test`. The agent records the exact commands in `README.md`.

## Step 5: Build milestone by milestone

Approve a milestone only after doing its check yourself. Milestones 1 to 8 give a complete booking site with reviews; 9 to 13 add the extras; 14 puts it online.

| # | What gets built | Have ready | How you check it yourself |
| --- | --- | --- | --- |
| 1 | Project skeleton, both languages, automatic database setup | Step 2 | `/mk` and `/en` open in the browser. `git status` does not list `.env.local`. In Supabase, the Table Editor lists the tables, Authentication shows your user, and Storage shows a `gallery` bucket. |
| 2 | The logic that works out free time slots | Nothing | The agent shows every availability test passing. Ask it to list the test names. |
| 3 | Reading your Google Calendar | Step 3 | Add an event on your phone for a date next month. Within a minute those hours are gone from that date's free times. Delete it and they return. |
| 4 | The booking page | Nothing | Pick acts, a length, a date and a time. Dates with no free time cannot be clicked. Repeat with the browser window narrowed to phone width. |
| 5 | Sending a booking request | Resend key | Send a real request: a row appears in Supabase's `bookings` table, a "PENDING" event appears on the Gigs calendar, two emails arrive. Then request the same slot from two browser windows: one succeeds, one says the time was just taken. |
| 6 | Admin area | Your Supabase user | Sign in with your email. Try another email: no link, identical message. Accept a request: the calendar event becomes confirmed. Decline another: its event disappears and the slot is free again. |
| 7 | Hourly job, home, status and privacy pages | Nothing | Have the agent set the pending expiry very short, send a request, and run the job by hand: the request becomes expired and its event disappears. Restore the setting. |
| 8 | Reviews | Nothing | Have the agent create a past test gig and run the job. Open the emailed review link, submit, and confirm it shows only after you approve it. The link refuses a second use. |
| 9 | Manual gigs and blocked dates | Nothing | Add a gig in admin: its slot is gone publicly and it is on your calendar. Block a day: it cannot be picked. |
| 10 | "Ask anyway" enquiries | Nothing | Send an enquiry for a full date: it appears in admin, both emails arrive, no slot is held. Turn it into a gig. |
| 11 | Gallery | Nothing | Upload a photo and add a video link. Both show and filter correctly. A wrong file type is refused. |
| 12 | Act pages and search visibility | Your city in admin settings | `/mk/piano` and `/en/piano` open. `/sitemap.xml` and `/robots.txt` open. View source shows each page's own title and description. |
| 13 | Client cancel and reschedule | Contact email and phone in admin settings | Make a test booking and accept it. On its status page press "Cancel or change", open the emailed link, move the gig to another free time, then cancel it. Your Gigs calendar follows each step. A gig 2 days away offers no change. |
| 14 | Final checks and deployment | Step 6 | Every test passes and a full real booking works on the live address. |

Before launch, ask the agent for a script that deletes test bookings, reviews and enquiries, and remove the test events from your Gigs calendar.

## Step 6: Put it online

**The full, current steps are in [DEPLOYMENT.md](DEPLOYMENT.md)** (written in milestone 14): a separate database for the live site, sending email through Gmail until you have a domain, letting every admin receive sign-in links, every Netlify variable, and checks after the first deploy. Where this step and DEPLOYMENT.md differ, follow DEPLOYMENT.md. The short version:

You can do this as early as milestone 5 to test on a real address.

1. Push the code to GitHub (`git push`).
2. In Netlify, add a new project, choose Import from Git, and pick the `gig-booking` repository. Netlify recognises Next.js and sets the build up automatically.
3. In the project's settings, add every environment variable from `.env.local`, including `DATABASE_URL`. Set `APP_URL` to the site's Netlify address. Each deploy applies any new database changes before it builds.
4. Deploy and open the address Netlify gives you (ending in `netlify.app`).
5. In Supabase, Authentication, URL Configuration: change the Site URL to the live address and add it to the redirect URLs. Otherwise sign-in links open `localhost`.
6. The hourly job is a Netlify scheduled function. It runs only on the published production site and cannot be opened as a web address. Test it with **Run now** on Netlify's Functions page.

When you have your domain:

1. Buy it from any registrar.
2. In Netlify, add it under Domain management and follow the DNS instructions. The https certificate is issued automatically.
3. Update `APP_URL` in Netlify and redeploy. Update the Supabase Site URL and redirect URLs.
4. In Resend, add the domain and create the DNS records it lists at your registrar. Once verified, set `EMAIL_FROM` to an address on your domain. Until then, clients will not receive emails.

After this, every `git push` to the main branch updates the live site within a few minutes.

## Step 7: Before you go live

Do these on the live site.

- [ ] A full booking from a phone: request, both emails, pending event on the Gigs calendar
- [ ] Accept it in admin: client email arrives, event becomes confirmed
- [ ] Emails arrive at an address that is not yours, and not in spam
- [ ] Sign-in link opens the live site, not localhost
- [ ] A different email on the login page gets no link
- [ ] The hourly job ran (check its log on Netlify's Functions page)
- [ ] Real working hours, setup times and gig lengths entered in admin settings
- [ ] Calendar IDs entered; an event on your personal calendar blocks its slot
- [ ] Real texts in both languages; no `[BRACKETS]` left on the site
- [ ] Macedonian letters ѓ, ќ, ѕ, љ, њ, џ display correctly in headings
- [ ] Privacy page reads correctly and the consent checkbox links to it
- [ ] Social links point to your real profiles
- [ ] Test bookings, reviews and enquiries deleted; test events removed from the calendar
- [ ] Two-step verification on for email, GitHub, Supabase, Netlify and Google
- [ ] Site verified in Google Search Console and the sitemap submitted

## If something goes wrong

| What you see | Likely cause | What to do |
| --- | --- | --- |
| "Availability can't be loaded" on every date | Calendar not shared with the service account, wrong calendar ID, or Calendar API not enabled | Redo step 3, items 2, 5, 6 and 7 |
| An error mentioning the private key or "DECODER" | Line breaks in the Google key were lost | Paste it again exactly as in the JSON file, with every `\n`, in double quotes |
| Google will not let you create a service account key | Organisation policy on a work or school account | Use a personal Google account for the Cloud project |
| Sign-in link never arrives | Email does not match any address in `ADMIN_EMAIL`, or Supabase's sender is limited | Check spelling and spam; connect Resend as custom SMTP |
| Sign-in link opens `localhost` | Supabase Site URL still local | Step 6, item 5 |
| You get emails but clients do not | Resend domain not verified | Step 6, domain item 4 |
| Works locally, fails on Netlify | An environment variable is missing or mistyped | Compare Netlify's list with `.env.local`, name by name |
| Hourly job never runs | It only runs on the published production site | Use Run now; check its log |
| Site stops after a quiet week | Free Supabase project paused | Press Resume in the Supabase dashboard |
| `npm run db:setup` cannot connect | Wrong database password, special characters in it not URL-encoded, or the direct connection string was copied | Copy the **Session pooler** string again; reset the database password in Supabase if unsure |
| The setup warns about extra users | Someone signed up before sign-ups were turned off | Delete them under Authentication, Users, and check the sign-up setting is off |
| Every slot says "just taken" | Old test bookings still pending or accepted | Decline or delete them in admin |
| Times are an hour off | Timezone setting | Check it is `Europe/Skopje`; rerun the clock-change tests |
| The agent keeps breaking earlier features | It is not running the full test set | Tell it to run every test after each change |

## After launch

- Weekly: glance at admin for requests, enquiries and calendar warnings.
- Monthly: have the agent update dependencies, run every test, and deploy only if all pass.
- Changing anything: update `IMPLEMENTATION_PLAN.md` first, then have the agent implement it with a test.
- Database changes go in a new migration file, never by editing `0001_init.sql`. They are applied automatically on the next deploy, or with `npm run db:migrate`.
- Backups: the free database has, as far as I know, no automatic backups. Export the `bookings` table now and then, or move to the paid plan.
- If a key may have leaked: create a new one in that service, replace it in Netlify, redeploy, delete the old one.

## Notes on accuracy

The Supabase key names and the Netlify deployment and scheduling steps were checked against those services' documentation on 2026-11-16. The Google Cloud, Supabase Authentication and Resend steps are from general knowledge of those dashboards and may differ slightly from what you see.
