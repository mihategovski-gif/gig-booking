# How to use the booking site

This guide explains how the site works day to day. Part 1 is for clients: people who visit the site to book the artist. Part 2 is for admins: the artist and anyone else whose address is listed in `ADMIN_EMAIL`.

For setting the site up, see `BUILD_GUIDE.md` and `DEPLOYMENT.md`. Numbers marked "by default" can be changed in admin **Поставки** (Settings).

## Contents

- [How it works in one minute](#how-it-works-in-one-minute)
- [Part 1: For clients](#part-1-for-clients)
- [Part 2: For admins](#part-2-for-admins)
- [Quick reference](#quick-reference)

---

## How it works in one minute

1. A client picks a gig length, a date and a start time. The site only offers times when the artist is free.
2. The client fills in their details and sends a **request**. The time is held for them, and a `PENDING` event appears on the Gigs calendar.
3. An admin **accepts** or **declines** the request in admin. The client gets an email either way.
4. Up to 3 days before the gig, the client can cancel or move it themselves.
5. After the gig, the client is asked for a **review**. It appears on the site once an admin approves it.

The artist's own Google Calendar decides when the artist is busy. Anything marked Busy there removes those times from the site.

---

## Part 1: For clients

The site is in Macedonian (`/mk`) and English (`/en`). The MK/EN switch at the top changes the language on any page. Clients don't need an account or a password.

### The pages

| Page | What it shows |
| --- | --- |
| **Home** | Introduction, the piano act, a few gallery items, the newest reviews, "Check availability" |
| **Piano** | About the piano act, its photos and videos, reviews of piano gigs, a button to book |
| **Book** | The booking calendar (below) |
| **Gallery** | Photos and videos from past gigs, filtered by event type. Click one to open it larger |
| **Reviews** | The average rating, every published review, and the artist's social media links |
| **Privacy** | What the site stores, why, and for how long |

### Booking a date

On **Book a date** ("Check availability"):

1. **Length.** Choose how long the gig should be with the minus and plus buttons (1 to 8 hours by default).
2. **Date.** The month calendar outlines every date that still has a free time for that length. Dates without one are crossed out and can't be picked. Use the arrows to change month. Changing the length updates the calendar.
3. **Start time.** Each button shows the full time range, for example `20:00 – 00:00`. Setup and pack-down time is already allowed for, so the times shown can really be booked.
4. **Continue to your details.** The summary bar shows the choice. Fill in:
   - full name, email and phone (all required);
   - type of event, venue name and venue address;
   - number of guests and notes (optional);
   - the privacy consent box.
5. **Send booking request.** The client is taken to their **status page**.

Rules the calendar applies:
- A booking must be made at least 48 hours ahead, and at most 540 days ahead (both by default).
- A gig must start and end within the artist's working hours for that day.
- If two people pick the same time at the same moment, only one gets it. The other sees "That time was just taken" and the free times reload.
- If the calendar can't be checked right now, the page says so and offers no times. It never shows a time that might not be free.

### After sending: the status page

Each request gets a 10-character **request code** and its own page, `/en/booking/<code>`. The link is also in the confirmation email. The page shows:
- the status, the date, time and length, the event type and the venue;
- the email address the request was sent from. If that address is wrong, the client should get in touch and give the request code;
- any message from the artist.

| Status | What it means |
| --- | --- |
| **Waiting for an answer** | The artist hasn't replied yet. The time is held, but this is a request, not a confirmed booking |
| **Confirmed** | The artist accepted. The date is booked |
| **Not accepted** | The artist declined. The time is free again |
| **Lapsed** | The request wasn't answered in time. The time is free again |
| **Cancelled** | The booking was cancelled, by the artist or at the client's request |

**How long a request holds the time:** up to 72 hours (by default), but never later than 24 hours before the gig. After that it lapses by itself and the client is emailed.

### Cancelling or changing a booking

The client can do this themselves, from the status page:

- **A confirmed gig** can be cancelled or moved online until **3 calendar days before the gig** (by default). For a gig on 20 January, the last day is 17 January, until midnight. The status page shows the last day.
- **A request still waiting for an answer** can be withdrawn at any time. To get a different time, the client withdraws it and books again.
- After the deadline, the status page shows the contact email and phone instead.
- A booking made without an email address (a gig added in admin) can't be changed online.

How it works:
1. On the status page, press **Cancel or change**. The site emails a link to the booking's email address. Anyone can open the status page, for example a venue it was forwarded to, so this proves it's really the client.
2. Open the emailed link. It works for 60 minutes and only once. Opening it changes nothing by itself.
3. Choose one:
   - **Move to another date or time**: pick a new date and start time from the free ones. The length stays the same. Press **Move the booking**. To change the length, the client contacts the artist.
   - **Cancel the booking** (or **Withdraw the request**): optionally give a reason, which the artist sees, then confirm.
4. The change takes effect at once. The client and every admin get an email, and the Gigs calendar is updated.

A new link can be requested at most once every 5 minutes for the same booking.

### When the date isn't free: "Ask anyway"

Under the calendar, **Is your date not free? Ask anyway** opens a short form: the date, name and email; optionally the length, a preferred start time, a phone number and a message.

This is **a question, not a booking**. Nothing is reserved, there's no status page, and the date stays open to others. The client gets a copy by email, and the artist replies directly by email or phone.

### Leaving a review

About a day after a confirmed gig, the client receives an email with a private review link. It works for 60 days after the gig (by default) and only once.

The form asks for a rating from 1 to 5 stars, a review of up to 1,000 characters, and the name to show. The suggested name is the first name and the first letter of the surname, and the client can change it.

The review appears on the site only after the artist has read and approved it. It shows the chosen name, event type, act and month, never the client's email, phone or venue.

### Emails a client receives

| When | Email |
| --- | --- |
| They send a request | Request received, with the status page link and when to expect an answer |
| The artist accepts | Booking confirmed, with any message from the artist |
| The artist declines | Request not accepted, with any message |
| The request lapses | Request lapsed, with a link to book again |
| The booking is cancelled | Cancelled, with any message. It says so when it was at the client's request |
| The artist changes the time | Old and new time |
| They ask for a change link | The one-time link (60 minutes) |
| They move the gig themselves | Old and new time, and the last day for further changes |
| About a day after the gig | The review link |
| They send an "Ask anyway" question | A copy, stating clearly that it's not a booking |

Emails are sent in the language the client used. Replying to one goes to the contact email set in admin.

---

## Part 2: For admins

Admins are the addresses listed in `ADMIN_EMAIL` (for example the artist and a manager). Every admin has the same access, and each one receives every notification. The admin area is in Macedonian; this guide gives the Macedonian label with its meaning in brackets.

### Signing in and out

1. Open `/admin` (for example `https://<site>/admin`).
2. Type your email and press **Испрати линк за најава** (Send sign-in link).
3. Open the link from your email **in the same browser**. It works for one hour.

The page always shows the same message, whether or not the address has access, so it never reveals who the admins are. Only `ADMIN_EMAIL` addresses get a link.

You stay signed in for 7 days. Sign out with **Одјава** (Sign out) in the sidebar. Removing an address from `ADMIN_EMAIL` ends that person's access at once.

### The sidebar

| Item | Meaning | The number beside it |
| --- | --- | --- |
| **Барања** | Requests | Requests waiting for an answer |
| **Свирки** | Gigs | |
| **Блокирани датуми** | Blocked dates | |
| **Прашања** | Enquiries ("Ask anyway") | New enquiries |
| **Галерија** | Gallery | |
| **Рецензии** | Reviews | Reviews waiting for approval |
| **Поставки** | Settings | |

The sidebar also shows the calendar connection: **поврзан** (connected), **нема пристап** (no access) or **не е поставен** (not set).

### A good routine

- **Every day, or whenever an email arrives:** answer new requests under **Барања**. A request lapses on its own after 72 hours (by default), and the time is then lost for both sides.
- **Weekly:** look at **Прашања**, **Рецензии** and any warning on **Свирки**.

### Requests (Барања)

Requests waiting for an answer come first, each showing the time left before it lapses (**истекува за …**). Below them are the previous requests from the last 60 days.

Each card shows the event type, date and time, client name, phone, email, venue, guests and notes. To answer:

1. Optionally type a **Порака до клиентот** (message to the client). It goes into the client's email and appears on their status page.
2. Press **Прифати** (Accept) or **Одбиј** (Decline).

**Accept** checks your calendars again first. If something is now busy at that time, for example an event you added after the request came in, you see **Во ова време календарот е зафатен** (the calendar is busy at this time) with what clashes. Check it, then press **Прифати сепак** (Accept anyway) or leave the request.

What happens next:

| Action | The booking | Gigs calendar | Client |
| --- | --- | --- | --- |
| Accept | Confirmed | `PENDING · Пијано · …` becomes `Пијано · …` | "Booking confirmed" email |
| Decline | Declined; the time is free again | Event deleted | "Not accepted" email |

A request can't be accepted after it has lapsed or after its start time.

### Gigs (Свирки)

A table of **Претстојни** (upcoming) and **Минати** (past) confirmed gigs: date, time, act, event, and whether the Gigs calendar is up to date. Gigs added by hand are labelled **Рачно додадена** (added by hand).

**Add a gig: Додај свирка.** Use this for a gig agreed by phone or in person:
1. Fill in the date, start time, length, client name, event type and venue. The address, email, phone, guests, notes and email language are optional.
2. Tick **Испрати потврда до клиентот по е-пошта** (email a confirmation) if you want the client told. This only works when you entered an email. Without an email, the client gets no emails at all from the site, including the review request.
3. Press **Додај ја свирката** (Add the gig).

A hand-added gig isn't limited by working hours, minimum notice or the 30-minute steps. Past dates are allowed, for example to record a gig that already happened. It's saved as confirmed, blocks the time on the site, and appears on the Gigs calendar.

If the time overlaps another booking, the site refuses it and names that booking. If it overlaps a busy calendar event or a blocked date, you see a warning with **Додај сепак** (Add anyway). That's normal when you already typed the gig into Google by hand: add it anyway, then delete your hand-made event in Google, because the site creates its own.

**Change the time: Промени време.** Pick the new date, start and length, then **Зачувај** (Save). The site checks the new time is free (ignoring this gig itself), moves the calendar event, and emails the client the old and new time. If the time isn't free, nothing changes.

**Cancel: Откажи.** Optionally write a message. Tick **На барање на клиентот** (at the client's request) if the client asked, for example by phone: their email then says it was cancelled at their request. The event is deleted from the Gigs calendar and the client is emailed. This can't be undone. Cancelling is allowed after the gig date too, for a gig that didn't happen; it then gets no review request.

**Client changes.** The section **Промени од клиенти** lists cancellations, withdrawals and moves clients made themselves in the last 30 days. Each booking also shows its history. These changes don't need your approval: you're told by email.

**Warnings on this page:**
- **Календарот Gigs не е ажуриран** (Gigs calendar not updated): writing to Google failed. The booking itself is saved, and the hourly job retries by itself.
- **Изменет во Google** (changed in Google): someone edited or deleted the site's event directly in Google Calendar. The site doesn't copy changes back from Google. Do it through the site instead:
  - gig really cancelled: **Откажи** here;
  - gig really moved: **Промени време** here, which also fixes the event;
  - event deleted by mistake: restore it from Google Calendar's Trash.

### Blocked dates (Блокирани датуми)

Block time when the artist isn't available, without opening Google Calendar.

1. **Додај блок** (Add block).
2. Choose **Од датум** (from) and **До датум** (to, inclusive).
3. Leave **Цели денови** (whole days) on to block from midnight to midnight, or turn it off and set a start time on the first day and an end time on the last.
4. Optionally add a private **Белешка** (note), then **Зачувај** (Save).

Blocked times are crossed out on the site at once. Visitors never see the block or its note, and blocks aren't written to Google Calendar.

If existing bookings fall inside a block, the block is still saved and you see a list of them. They stay as they are; cancel any that can't go ahead. Use **Измени** (Edit) or **Избриши** (Delete) to change a block.

### Enquiries (Прашања)

Questions from "Ask anyway", newest first, with the date, preferred start, length, client details, message and language. They hold no time on the site. **Reply to the client yourself** by email or phone; the site doesn't send replies.

| Button | What it does |
| --- | --- |
| **Означи како одговорено** | Mark answered |
| **Затвори** | Close |
| **Направи свирка** | Create gig: opens **Додај свирка** filled in from the enquiry. Saving it marks the enquiry answered and links it to the gig |

Closed enquiries are deleted automatically 12 months after they arrived (by default).

### Reviews (Рецензии)

Reviews arrive under **Чекаат одобрување** (waiting for approval). Nothing shows on the site until you approve it.

| Button | What it does |
| --- | --- |
| **Одобри** | Approve: publishes it on the reviews page, the home page and the piano page |
| **Сокриј** | Hide: removes it from the site |
| **Објави повторно** | Publish again: shows a hidden review again |
| **Јавен одговор** + **Зачувај одговор** | A public reply shown under the review. Leave it empty for no reply |

You can't change a review's rating, text or name. The average rating counts approved reviews only.

### Gallery (Галерија)

**Upload a photo: Прикачи фотографија.**
1. Choose a JPEG, PNG or WebP file (8 MB by default; phone photos are fine).
2. Write the caption in Macedonian and English. The caption is also what screen readers read aloud to blind visitors.
3. Choose the act and the event type, and optionally an order number.
4. Tick **Објави на сајтот** (publish) and press **Прикачи** (Upload).

The site turns the photo upright, shrinks it to at most 2000 pixels, and removes hidden details such as the GPS location before storing it. A photo can only be published with a caption in both languages.

**Add a video: Додај видео.** Paste a YouTube or Vimeo link starting with `https://`, write the captions, and optionally add a cover picture. On the site, the video loads only when a visitor presses play.

**Managing items.** Under **Во галеријата** (in the gallery):
- **Измени** (Edit) changes captions, act, event type or order;
- **Објави** / **Тргни од сајтот** publishes an item or takes it off the site;
- **Избриши** deletes the item and its file, and can't be undone.

A lower order number shows first; with the same number, the newest comes first. The first six published items appear on the home page, and items marked with the piano act appear on the piano page.

Publish only photos you have the right to use, and ask before posting photos of guests who can be recognised.

### Settings (Поставки)

Change what you need, then press **Зачувај ги поставките** (Save settings). Changes apply to the site straight away.

| Section | What you set |
| --- | --- |
| **Google календари** (Google calendars) | **Календари што блокираат термини**: the artist's calendars whose Busy events remove times, one calendar ID per line. **Календар Gigs**: the separate calendar the site writes requests and gigs to. It can't also be a blocking calendar |
| **Резервации** (Bookings) | Timezone; spacing between offered start times; length step; shortest and longest gig; minimum notice (hours); how far ahead (days); how long a request holds its time (hours); how long the review link works (days after the gig) |
| **Работно време** (Working hours) | From and to for each weekday, or **Не работам** (not working). If "to" is earlier than "from" (for example 10:00 to 02:00), the window runs past midnight. A gig must start and end inside it |
| **Настапи** (Acts) | Piano's name and description in both languages, which appear on the home and piano pages; setup and pack-down minutes; whether it's offered |
| **Социјални мрежи** (Social media) | A platform name and its `https://` address, shown in the footer and on the reviews page |
| **Подрачје** (Area) | City or region, used in page titles for search engines. For different forms per language, type `Скопје / Skopje` |
| Retention | How many months after the gig declined, lapsed and cancelled requests are deleted (12 by default); how many months closed enquiries are kept (12 by default) |
| **Галерија** (Gallery) | The largest photo upload (MB); which video sites are allowed |
| **Промени од клиентите** (Client changes) | Days before the gig until which clients can cancel or move online (3 by default); the **contact email and phone** shown to clients. The contact email is also where clients' replies go. Use an address that isn't an admin sign-in address; the page warns you if it is |

### How Google Calendar fits in

- **The artist's own calendar** blocks times. Only events marked **Busy** block. All-day events are usually created as **Free**, so set an all-day event to Busy if it should block the day. The site sees only busy times, never titles or details, and visitors never see anything from the calendar.
- **The Gigs calendar** is where the site writes:

  | Booking | Event on the Gigs calendar |
  | --- | --- |
  | New request | Tentative `PENDING · Пијано · <event type>` |
  | Accepted | Confirmed, `Пијано · <event type>` |
  | Time changed (by you or the client) | Moved |
  | Declined, lapsed or cancelled | Deleted |

  The event's location is the venue. Its description holds the client's name, phone, guests, notes and a link to the booking in admin.
- **Make every change through the site, not in Google.** Edits made in Google aren't copied back; the hourly job only flags them on **Свирки**.
- **An event you type into the Gigs calendar by hand also blocks that time.** But record phone bookings with **Додај свирка**, so they get a status page and a review request.
- Changes in Google show on the site within about a minute.

If the site loses access to a calendar, a banner explains which calendar and how to share it again. Every admin also gets an email, at most once a day. Until it's fixed, clients see "Availability can't be loaded" and can't send requests.

### Emails admins receive

Every admin gets each of these, as a separate email. Admin emails are in Macedonian.

| Subject starts with | When |
| --- | --- |
| **Ново барање** (new request) | A client sends a request. The link opens admin and doesn't accept or decline anything by itself |
| **Ново прашање** (new enquiry) | Someone uses "Ask anyway" |
| **Нова рецензија** (new review) | A client sends a review |
| **Клиентот откажа** / **Повлечено барање** (client cancelled / request withdrawn) | A client cancelled or withdrew online, with their reason if given |
| **Клиентот ја премести свирката** (client moved the gig) | A client moved a gig online, with the old and new time |
| **Сајтот не може да го прочита вашиот календар** (calendar access lost) | The site can't read a calendar (at most once a day) |

### What the site does by itself every hour

1. Marks requests that ran out of time as lapsed, deletes their calendar events and emails the clients.
2. Retries calendar writes that failed.
3. Compares the Gigs calendar with the bookings, and flags events changed or deleted in Google.
4. Sends review requests for confirmed gigs that ended at least 24 hours ago and have a client email.
5. Deletes declined, lapsed and cancelled requests 12 months after the gig date (by default). Confirmed gigs are kept.
6. Deletes closed enquiries 12 months after they arrived (by default).

You don't need to do anything for this. Running it twice does no harm.

### Common situations

| Situation | What to do |
| --- | --- |
| A client phones to book | **Свирки > Додај свирка** |
| A client phones to cancel | **Свирки > Откажи**, and tick **На барање на клиентот** |
| A client wants a different time | Within the deadline they can move it themselves from their status page. Otherwise use **Промени време** |
| A client wants a different length | Clients can't change the length online. Use **Промени време** and set the new length |
| A client typed the wrong email | They can't get emails or a change link. Ask for the request code and handle changes yourself in admin |
| The artist is away for a week | **Блокирани датуми > Додај блок** |
| A gig didn't happen | **Откажи**, even after the date. It then gets no review request |
| An unfair or fake review | Don't approve it, or **Сокриј** it |
| "Availability can't be loaded" on the site | Follow the banner in admin: usually a calendar is no longer shared with the site |
| A warning that the Gigs calendar isn't updated | Nothing to do: the site retries every hour. If it stays, check calendar access |
| Every time on a date looks taken | Check **Барања** and **Свирки** for old test or forgotten bookings, and **Блокирани датуми** |

---

## Quick reference

| Rule | Default |
| --- | --- |
| Minimum notice for a booking | 48 hours |
| Furthest ahead a client can book | 540 days |
| Gig length | 1 to 8 hours, in 30-minute steps |
| Setup / pack-down added around a gig | 30 / 15 minutes |
| A request holds its time | Up to 72 hours, never later than 24 hours before the gig |
| Clients can cancel or move a confirmed gig online | Until 3 calendar days before the gig |
| Client change link | Works 60 minutes, once; one new link per 5 minutes |
| Review request | Sent about a day after the gig; the link works 60 days |
| Requests that didn't happen are deleted | 12 months after the gig date |
| Closed enquiries are deleted | 12 months after they arrived |
| Admin sign-in link | Works 1 hour; you stay signed in 7 days |
| Booking requests per visitor | 5 per hour |
