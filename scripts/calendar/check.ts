// npm run calendar:check
//
// Tests the Google Calendar connection for the calendars stored in settings:
//   1. the service account key is accepted,
//   2. each blocking calendar can be read with a free/busy query (read only),
//   3. the Gigs calendar can be read, and written: one test event is created
//      and deleted again straight away.
// It never creates, changes or deletes anything on a blocking calendar, and it
// refuses to write if the Gigs calendar is also listed as a blocking calendar.
// It prints no secrets and no event details, only counts.
import "../db/env";
import { DateTime } from "luxon";
import { calendarApi, CALENDAR_SCOPE, serviceAccountFromEnv, toCalendarError, type CalendarErrorKind } from "../../lib/calendar";
import { auth } from "@googleapis/calendar";
import { connectToDatabase, runScript } from "../db/cli";

const SA = "the service account (client_email in its JSON key file, also GOOGLE_SERVICE_ACCOUNT_EMAIL in .env.local)";

function fixFor(kind: CalendarErrorKind, role: "blocking" | "gigs"): string {
  const right = role === "blocking" ? '"See only free/busy (hide details)"' : '"Make changes to events"';
  const share =
    `In Google Calendar on a computer: Settings > click the calendar under "Settings for my calendars" > ` +
    `"Share with specific people or groups" > "+ Add people and groups" > enter ${SA} > permission ${right} > Send.`;
  switch (kind) {
    case "auth":
      return "Google rejected the key. Check GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY in .env.local match the downloaded JSON key file (keep every \\n, wrap the key in double quotes), and that the key was not deleted in Google Cloud.";
    case "not_found":
      return `The calendar is not shared with the service account, or the calendar ID is wrong. ${share} If it is already shared, check the ID under "Integrate calendar" > "Calendar ID".`;
    case "permission":
      return role === "gigs"
        ? `The calendar is shared, but without write access. Change the service account's permission on this calendar to "Make changes to events". ${share}`
        : `The calendar is shared, but Google refuses the free/busy read. ${share}`;
    default:
      return "A temporary error from Google or the network. Run the check again in a minute. If it keeps failing, check that the Google Calendar API is enabled in the Google Cloud project.";
  }
}

runScript(async () => {
  const client = await connectToDatabase();
  let blocking: string[];
  let gigs: string | null;
  let zone: string;
  try {
    const { rows } = await client.query<{ blocking_calendar_ids: string[]; gigs_calendar_id: string | null; timezone: string }>(
      "select blocking_calendar_ids, gigs_calendar_id, timezone from public.settings where id = true",
    );
    if (rows.length !== 1) throw new Error("The settings row is missing. Run npm run db:setup first.");
    blocking = rows[0].blocking_calendar_ids;
    gigs = rows[0].gigs_calendar_id;
    zone = rows[0].timezone;
  } finally {
    await client.end();
  }
  if (blocking.length === 0 || !gigs) {
    throw new Error("Calendar IDs are not stored yet. Run: npm run calendar:set -- --blocking <id> --gigs <id>");
  }

  let failures = 0;
  const report = (ok: boolean, line: string, fix?: string) => {
    console.log(`  ${ok ? "OK  " : "FAIL"}  ${line}`);
    if (fix) console.log(`        Fix: ${fix}`);
    if (!ok) failures++;
  };

  // 1. Credentials
  console.log("\n1. Service account key");
  try {
    const { email, key } = serviceAccountFromEnv();
    await new auth.JWT({ email, key, scopes: [CALENDAR_SCOPE] }).authorize();
    report(true, "Google accepted the service account key");
  } catch (error) {
    const e = toCalendarError(error);
    report(false, "Google did not accept the service account key", fixFor(e.kind === "other" ? "other" : "auth", "gigs"));
    throw new Error("Stopped: fix the key first, then run npm run calendar:check again.");
  }

  const api = calendarApi();
  const now = DateTime.utc();
  const next30 = { timeMin: now.toISO()!, timeMax: now.plus({ days: 30 }).toISO()! };

  // 2. Blocking calendars: free/busy only. Never written to.
  console.log("\n2. Blocking calendars (read only)");
  for (const id of blocking) {
    try {
      const res = await api.freebusy.query({ requestBody: { ...next30, timeZone: "UTC", items: [{ id }] } });
      const entry = res.data.calendars?.[id];
      const err = entry?.errors?.[0];
      if (!entry || err) {
        const kind: CalendarErrorKind = err?.reason === "notFound" ? "not_found" : "other";
        report(false, `${id}: cannot read free/busy (${err?.reason ?? "no answer"})`, fixFor(kind, "blocking"));
      } else {
        report(true, `${id}: can read free/busy (${entry.busy?.length ?? 0} busy periods in the next 30 days)`);
      }
    } catch (error) {
      const e = toCalendarError(error, id);
      report(false, `${id}: cannot read free/busy (${e.kind})`, fixFor(e.kind, "blocking"));
    }
  }

  // 3. Gigs calendar: read, then write and delete one test event.
  console.log("\n3. Gigs calendar (read and write)");
  if (blocking.includes(gigs)) {
    report(false, `${gigs} is also a blocking calendar; the write test was skipped to protect it`,
      "Store a separate Gigs calendar with npm run calendar:set.");
  } else {
    let canRead = false;
    try {
      const meta = await api.calendars.get({ calendarId: gigs });
      const list = await api.events.list({ calendarId: gigs, ...next30, singleEvents: true, maxResults: 250, fields: "items(id)" });
      report(true, `${gigs}: can read events (calendar "${meta.data.summary ?? "?"}", ${list.data.items?.length ?? 0} events in the next 30 days)`);
      canRead = true;
    } catch (error) {
      const e = toCalendarError(error, gigs);
      report(false, `${gigs}: cannot read events (${e.kind})`, fixFor(e.kind, "gigs"));
    }

    if (canRead) {
      // A 15-minute event far in the future, at 04:00 local time, removed immediately.
      const start = now.setZone(zone).plus({ days: 500 }).set({ hour: 4, minute: 0, second: 0, millisecond: 0 });
      let eventId: string | null = null;
      try {
        const created = await api.events.insert({
          calendarId: gigs,
          requestBody: {
            summary: "Connection test (gig-booking), safe to delete",
            start: { dateTime: start.toISO()!, timeZone: zone },
            end: { dateTime: start.plus({ minutes: 15 }).toISO()!, timeZone: zone },
            transparency: "transparent",
            extendedProperties: { private: { connectionTest: "1" } },
          },
          fields: "id",
        });
        eventId = created.data.id ?? null;
        report(true, `${gigs}: can create events (test event created)`);
      } catch (error) {
        const e = toCalendarError(error, gigs);
        report(false, `${gigs}: cannot create events (${e.kind})`, fixFor(e.kind === "not_found" ? "permission" : e.kind, "gigs"));
      }

      if (eventId) {
        try {
          await api.events.delete({ calendarId: gigs, eventId, sendUpdates: "none" });
          report(true, `${gigs}: can delete events (test event removed)`);
        } catch (error) {
          const e = toCalendarError(error, gigs);
          report(false, `${gigs}: could not delete the test event (${e.kind})`,
            `Delete "Connection test (gig-booking), safe to delete" on ${start.toISODate()} at 04:00 from the Gigs calendar by hand.`);
        }
      }
    }
  }

  console.log(failures === 0 ? "\nAll calendar checks passed." : `\n${failures} check(s) failed. See "Fix" above.`);
  if (failures > 0) throw new Error("Calendar check failed.");
});
