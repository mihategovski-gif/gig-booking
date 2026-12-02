// The hourly job (plan section 12) against a real PostgreSQL test database
// (PGlite, or TEST_DATABASE_URL; never DATABASE_URL), with a fake Google
// Calendar and a fake mailbox. Milestone 7 "done when": tasks 1, 2, 3 and 5
// work and are safe to run twice.
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BookingRequest } from "@/lib/booking-request";
import { CalendarError } from "@/lib/calendar";
import { JOB_LEASE_SECONDS, JOB_NAME, MAX_PER_TASK, type JobReport } from "@/lib/cron";
import { bookingEnv } from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";
const DATE = DateTime.now().setZone(ZONE).plus({ days: 30 }).toISODate()!;
const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;

function request(overrides: Partial<BookingRequest> = {}): BookingRequest {
  return {
    acts: ["piano"],
    hours: 1,
    start: iso(local(DATE, "12:00")),
    clientName: "Ana Petrovska",
    email: "ana@example.com",
    phone: "+389 70 123 456",
    eventType: "Wedding",
    venueName: "Lake Hotel",
    venueAddress: "Quay 1, Ohrid",
    guests: 80,
    notes: null,
    locale: "en",
    consent: true,
    website: "",
    ...overrides,
  } as BookingRequest;
}

/** Narrows a task result to its success shape (fails the test otherwise). */
function ok<T>(r: { ok: true } & T): T;
function ok<T>(r: ({ ok: true } & T) | { ok: false; error: string }): T;
function ok<T>(r: ({ ok: true } & T) | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`task failed: ${r.error}`);
  const rest: Record<string, unknown> = { ...r };
  delete rest.ok;
  return rest as T;
}

function compare(r: JobReport) {
  const v = ok(r.calendarCompare);
  if ("skipped" in v) throw new Error("compare skipped");
  return v;
}

describe.skipIf(!available)("hourly job (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t);
  });
  afterEach(async () => {
    await t.close();
  });

  /** A pending web booking at `time` on DATE; returns id, code and event id. Clears the mailbox. */
  async function pending(time: string, overrides: Partial<BookingRequest> = {}) {
    const r = await env.service.createRequest(request({ start: iso(local(DATE, time)), ...overrides }));
    if (r.kind !== "created") throw new Error(`booking not created: ${r.kind}`);
    const row = (await env.booking(r.code))!;
    env.mailbox.length = 0;
    return { id: String(row.id), code: r.code, eventId: row.google_event_id == null ? null : String(row.google_event_id) };
  }
  async function accepted(time: string) {
    const b = await pending(time);
    const result = await env.admin.accept(b.id, {});
    if (!result.ok) throw new Error("accept failed");
    env.mailbox.length = 0;
    return b;
  }
  /** A finished booking whose gig ended `monthsAgo` months ago, inserted directly (as if it aged). */
  async function oldBooking(status: "declined" | "expired" | "cancelled" | "accepted", monthsAgo: number, code: string) {
    const start = DateTime.utc().minus({ months: monthsAgo, days: 1 }).startOf("hour");
    const end = start.plus({ hours: 2 });
    await env.db.query(
      `insert into bookings (code, status, starts_at, ends_at, block_range, expires_at, client_name, email, phone,
                             event_type, venue_name, venue_address, locale, created_at)
       values ($1, $2::booking_status, $3, $4, tstzrange($3, $4), $3, 'Old client', 'old@example.com', '070000000',
               'Party', 'Old venue', 'Old address', 'mk', $3::timestamptz - interval '10 days')`,
      [code, status, start.toISO(), end.toISO()],
    );
    await env.db.query("insert into booking_acts (booking_id, act_id) select id, 'piano' from bookings where code = $1", [code]);
  }
  /** Every booking row, for comparing the database before and after a run. */
  async function snapshot() {
    const { rows } = await env.db.query<Record<string, unknown>>(
      `select code, status, google_event_id, calendar_sync_failed, calendar_mismatch::text as mismatch, starts_at::text as starts
         from bookings order by code`,
    );
    return rows;
  }
  const run = async () => {
    const outcome = await env.job.run();
    if (outcome.status !== "done") throw new Error(outcome.status);
    return outcome.report;
  };

  describe("task 1: expire lapsed holds", () => {
    it("expires the booking, deletes its calendar event and emails the client; a second run does nothing", async () => {
      const lapsed = await pending("12:00");
      const live = await pending("16:00");
      await env.db.query("update bookings set expires_at = now() - interval '1 minute' where id = $1", [lapsed.id]);

      const first = await run();
      expect(ok(first.expire)).toEqual({ expired: [lapsed.code], more: false });
      const row = (await env.booking(lapsed.code))!;
      expect(row.status).toBe("expired");
      expect(row.google_event_id).toBeNull();
      expect(env.calendar.events.has(lapsed.eventId!)).toBe(false);
      expect(env.calendar.deleted).toEqual([lapsed.eventId]);
      expect(env.mailbox.map((m) => [m.to, m.subject.split(" · ")[0]])).toEqual([["ana@example.com", "Your request has lapsed"]]);
      expect(env.mailbox[0].idempotencyKey).toBe(`booking-${lapsed.id}-expired`);
      expect((await env.booking(live.code))!.status).toBe("pending");

      const second = await run();
      expect(ok(second.expire)).toEqual({ expired: [], more: false });
      expect(env.mailbox).toHaveLength(1);
      expect(env.calendar.deleted).toHaveLength(1);
    });

    it("a failed event delete is flagged and finished by the calendar retry of the next run", async () => {
      const lapsed = await pending("12:00");
      await env.db.query("update bookings set expires_at = now() - interval '1 minute' where id = $1", [lapsed.id]);
      env.calendar.failWrites = new CalendarError("Google is down", "other");

      const first = await run();
      expect(ok(first.expire).expired).toEqual([lapsed.code]);
      expect(ok(first.calendarRetry)).toEqual({ fixed: [], stillFailing: [lapsed.code], more: false });
      expect((await env.booking(lapsed.code))!.calendar_sync_failed).toBe(true);
      expect(env.mailbox).toHaveLength(1); // the client is still told

      env.calendar.failWrites = null;
      const second = await run();
      expect(ok(second.expire).expired).toEqual([]);
      expect(ok(second.calendarRetry)).toEqual({ fixed: [lapsed.code], stillFailing: [], more: false });
      const row = (await env.booking(lapsed.code))!;
      expect([row.google_event_id, row.calendar_sync_failed]).toEqual([null, false]);
      expect(env.calendar.events.has(lapsed.eventId!)).toBe(false);
      expect(env.mailbox).toHaveLength(1);
    });

    it("expires at most MAX_PER_TASK per run and says there is more", async () => {
      for (let i = 0; i < MAX_PER_TASK + 2; i++) {
        await env.db.query(
          `insert into bookings (code, status, starts_at, ends_at, block_range, expires_at, client_name, email, phone,
                                 event_type, venue_name, venue_address)
           values ($1, 'pending', now() + make_interval(days => 20 + $2), now() + make_interval(days => 20 + $2, hours => 1),
                   tstzrange(now() + make_interval(days => 20 + $2), now() + make_interval(days => 20 + $2, hours => 1)),
                   now() - interval '1 minute', 'X', 'x@example.com', '070000000', 'Party', 'V', 'A')`,
          [`BULK${String(i).padStart(6, "0")}`, i],
        );
      }
      const first = await run();
      expect(ok(first.expire).expired).toHaveLength(MAX_PER_TASK);
      expect(ok(first.expire).more).toBe(true);
      const second = await run();
      expect(ok(second.expire)).toMatchObject({ more: false });
      expect(ok(second.expire).expired).toHaveLength(2);
    });
  });

  describe("task 2: retry calendar writes", () => {
    it("creates the event a request could not get, then has nothing to do", async () => {
      env.calendar.failWrites = new CalendarError("Google is down", "other");
      const b = await pending("12:00");
      expect(b.eventId).toBeNull();
      expect((await env.booking(b.code))!.calendar_sync_failed).toBe(true);
      env.calendar.failWrites = null;

      const first = await run();
      expect(ok(first.calendarRetry)).toEqual({ fixed: [b.code], stillFailing: [], more: false });
      const row = (await env.booking(b.code))!;
      expect(row.calendar_sync_failed).toBe(false);
      const event = env.calendar.events.get(String(row.google_event_id))!.input;
      expect([event.bookingId, event.confirmed, event.title]).toEqual([b.id, false, "Пијано · Wedding"]);

      const writes = env.calendar.writeCalls;
      const second = await run();
      expect(ok(second.calendarRetry)).toEqual({ fixed: [], stillFailing: [], more: false });
      expect(env.calendar.writeCalls).toBe(writes);
    });

    it("confirms an accepted gig's event, deletes a declined request's event, and keeps failing ones flagged", async () => {
      const acc = await pending("10:00");
      const dec = await pending("14:00");
      const down = await pending("18:00");
      env.calendar.failWrites = new CalendarError("Google is down", "other");
      await env.admin.accept(acc.id, {});
      await env.admin.decline(dec.id, {});
      expect((await env.booking(acc.code))!.calendar_sync_failed).toBe(true);
      expect((await env.booking(dec.code))!.google_event_id).toBe(dec.eventId);
      // A third booking whose event cannot be written by the job either: keep it flagged.
      await env.db.query("update bookings set calendar_sync_failed = true where id = $1", [down.id]);

      env.calendar.failWrites = null;
      const realUpdate = env.calendar.updateBookingEvent.bind(env.calendar);
      env.calendar.updateBookingEvent = async (cal, eventId, input) => {
        if (input.bookingId === down.id) throw new CalendarError("No permission", "permission", cal);
        return realUpdate(cal, eventId, input);
      };

      const first = await run();
      expect(ok(first.calendarRetry)).toEqual({ fixed: [acc.code, dec.code].sort(), stillFailing: [down.code], more: false });
      expect(env.calendar.events.get(acc.eventId!)!.input.confirmed).toBe(true);
      expect(env.calendar.events.has(dec.eventId!)).toBe(false);
      expect((await env.booking(dec.code))!.google_event_id).toBeNull();
      expect((await env.booking(down.code))!.calendar_sync_failed).toBe(true);

      const second = await run();
      expect(ok(second.calendarRetry)).toEqual({ fixed: [], stillFailing: [down.code], more: false });
    });

    it("finishes writes a stopped server left undone: an event for a finished request, a request with no event", async () => {
      const finished = await pending("10:00");
      const noEvent = await pending("14:00");
      const fresh = await pending("18:00");
      // The server stopped after marking it declined, before deleting the event.
      await env.db.query("update bookings set status = 'declined' where id = $1", [finished.id]);
      // The server stopped before creating the event (11 and 1 minutes ago).
      await env.db.query("update bookings set google_event_id = null, created_at = now() - interval '11 minutes' where id = $1", [noEvent.id]);
      await env.db.query("update bookings set google_event_id = null, created_at = now() - interval '1 minute' where id = $1", [fresh.id]);
      env.calendar.events.delete(noEvent.eventId!);
      env.calendar.events.delete(fresh.eventId!);

      const first = await run();
      expect(ok(first.calendarRetry)).toEqual({ fixed: [finished.code, noEvent.code].sort(), stillFailing: [], more: false });
      expect(env.calendar.events.has(finished.eventId!)).toBe(false);
      expect((await env.booking(noEvent.code))!.google_event_id).not.toBeNull();
      // Created a minute ago: its own request may still be writing it.
      expect((await env.booking(fresh.code))!.google_event_id).toBeNull();

      const second = await run();
      expect(ok(second.calendarRetry).fixed).toEqual([]);
    });
  });

  describe("task 3: compare the Gigs calendar with the bookings", () => {
    it("flags events deleted, moved or left over in Google, changes nothing on a second run, and clears fixed ones", async () => {
      const deleted = await accepted("10:00");
      const moved = await pending("14:00");
      const fine = await pending("18:00");
      const declined = await pending("21:00");
      await env.admin.decline(declined.id, {});

      env.calendar.deleteInGoogle(deleted.eventId!);
      const movedStart = local(DATE, "15:00");
      env.calendar.moveInGoogle(moved.eventId!, movedStart, movedStart.plus({ hours: 1 }));
      const stray = env.calendar.addStrayEvent(declined.id, local(DATE, "21:00"), local(DATE, "22:00"));
      env.calendar.addStrayEvent("6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", local(DATE, "08:00"), local(DATE, "09:00")); // booking long gone

      const first = await run();
      const c1 = compare(first);
      expect(c1.flagged).toEqual(
        [
          { code: deleted.code, kind: "missing" },
          { code: moved.code, kind: "moved" },
          { code: declined.code, kind: "extra" },
        ].sort((a, b) => a.code.localeCompare(b.code)),
      );
      expect(c1).toMatchObject({ cleared: [], stillFlagged: 0, unknownEvents: 1, checkedBookings: 3 });
      const m = (await env.booking(moved.code))!.calendar_mismatch as Record<string, string>;
      expect(m.kind).toBe("moved");
      expect(DateTime.fromISO(m.event_start).toMillis()).toBe(movedStart.toMillis());
      expect((await env.booking(fine.code))!.calendar_mismatch).toBeNull();
      // Nothing is copied back from Google: the bookings keep their times and statuses.
      expect(ts((await env.booking(moved.code))!.starts_at).toMillis()).toBe(local(DATE, "14:00").toMillis());
      expect((await env.booking(deleted.code))!.status).toBe("accepted");
      // Admin sees them.
      const list = await env.admin.list();
      expect(list.filter((b) => b.calendarMismatch).map((b) => b.code).sort()).toEqual([deleted.code, moved.code, declined.code].sort());

      const before = await snapshot();
      const writes = env.calendar.writeCalls;
      const second = await run();
      expect(compare(second)).toMatchObject({ flagged: [], cleared: [], stillFlagged: 3, unknownEvents: 1 });
      expect(await snapshot()).toEqual(before);
      expect(env.calendar.writeCalls).toBe(writes);

      // The artist fixes things: moves the event back in Google, deletes the stray one,
      // and moves the other gig in admin, which writes its event again.
      env.calendar.moveInGoogle(moved.eventId!, local(DATE, "14:00"), local(DATE, "15:00"));
      env.calendar.events.delete(stray);
      const changed = await env.admin.changeTime(deleted.id, { start: iso(local(DATE, "11:00")), hours: 1 });
      expect(changed.ok).toBe(true);
      expect((await env.booking(deleted.code))!.calendar_mismatch).toBeNull(); // the app wrote the event

      const third = await run();
      expect(compare(third)).toMatchObject({ flagged: [], cleared: [declined.code, moved.code].sort(), stillFlagged: 0 });
      expect((await env.booking(moved.code))!.calendar_mismatch).toBeNull();
      expect((await env.booking(declined.code))!.calendar_mismatch).toBeNull();
    });

    it("leaves bookings with a failed write to task 2 and does not flag them", async () => {
      env.calendar.failWrites = new CalendarError("Google is down", "other");
      const b = await pending("12:00");
      const first = await run(); // still down: retry fails, compare must not call it "missing"
      expect(ok(first.calendarRetry).stillFailing).toEqual([b.code]);
      expect(compare(first).flagged).toEqual([]);
    });

    it("a Gigs calendar that cannot be read fails only this task and shows the admin banner", async () => {
      await pending("12:00");
      env.calendar.failList = new CalendarError("No permission", "permission", "gigs@group.calendar.google.com");
      const report = await run();
      expect(report.ok).toBe(false);
      expect(report.calendarCompare).toEqual({ ok: false, error: "calendar: permission" });
      expect(report.expire.ok && report.calendarRetry.ok && report.retention.ok).toBe(true);
      expect((await env.calendarStatus.get()).failureKind).toBe("permission");
      expect(env.mailbox.map((m) => m.subject)).toEqual(["Сајтот не може да го прочита вашиот календар"]);
    });

    it("is skipped while no Gigs calendar is set", async () => {
      await env.db.query("update settings set gigs_calendar_id = null");
      expect(ok((await run()).calendarCompare)).toEqual({ skipped: "gigs_calendar_not_set" });
    });
  });

  describe("task 5: delete old finished requests", () => {
    it("deletes declined, expired and cancelled requests past the retention period, keeps accepted gigs, and deletes nothing more on a second run", async () => {
      await oldBooking("declined", 13, "OLDDECLINED");
      await oldBooking("expired", 13, "OLDEXPIRED0");
      await oldBooking("cancelled", 13, "OLDCANCELED");
      await oldBooking("accepted", 13, "OLDACCEPTED");
      await oldBooking("declined", 11, "RECENTDECLN");

      const first = await run();
      const r1 = ok(first.retention);
      expect(r1.deleted).toEqual(["OLDCANCELED", "OLDDECLINED", "OLDEXPIRED0"]);
      expect(DateTime.fromISO(r1.cutoff).toMillis()).toBeLessThan(DateTime.utc().minus({ months: 12 }).plus({ minutes: 1 }).toMillis());
      expect(await env.count("code like 'OLD%'")).toBe(1);
      expect((await env.booking("OLDACCEPTED"))!.status).toBe("accepted");
      expect(await env.booking("RECENTDECLN")).not.toBeNull();
      // booking_acts rows went with them.
      const { rows } = await env.db.query<{ n: number }>("select count(*)::int as n from booking_acts where booking_id not in (select id from bookings)");
      expect(Number(rows[0].n)).toBe(0);

      const second = await run();
      expect(ok(second.retention).deleted).toEqual([]);

      // The period is a setting: at 6 months the 11-month-old request goes too.
      await env.db.query("update settings set retention_months = 6");
      expect(ok((await run()).retention).deleted).toEqual(["RECENTDECLN"]);
    });
  });

  describe("safe to run twice", () => {
    it("a second run straight after the first changes nothing", async () => {
      // One of everything: a lapsed hold, a failed write, an event moved in Google, an old declined request.
      // (Creating a booking expires lapsed holds itself, edge case 1, so the hold lapses last.)
      const lapsed = await pending("10:00");
      env.calendar.failWrites = new CalendarError("Google is down", "other");
      const unsynced = await pending("13:00");
      env.calendar.failWrites = null;
      const moved = await accepted("17:00");
      env.calendar.moveInGoogle(moved.eventId!, local(DATE, "18:00"), local(DATE, "19:00"));
      await oldBooking("declined", 14, "OLDDECLINED");
      await env.db.query("update bookings set expires_at = now() - interval '1 minute' where id = $1", [lapsed.id]);

      const first = await run();
      expect(first.ok).toBe(true);
      expect(ok(first.expire).expired).toEqual([lapsed.code]);
      expect(ok(first.calendarRetry).fixed).toEqual([unsynced.code]);
      expect(compare(first).flagged).toEqual([{ code: moved.code, kind: "moved" }]);
      expect(ok(first.retention).deleted).toEqual(["OLDDECLINED"]);

      const rows = await snapshot();
      const mails = env.mailbox.length;
      const writes = env.calendar.writeCalls;
      const events = JSON.stringify([...env.calendar.events.entries()]);

      const second = await run();
      expect(second.ok).toBe(true);
      expect(ok(second.expire).expired).toEqual([]);
      expect(ok(second.calendarRetry)).toEqual({ fixed: [], stillFailing: [], more: false });
      expect(compare(second)).toMatchObject({ flagged: [], cleared: [], stillFlagged: 1 });
      expect(ok(second.retention).deleted).toEqual([]);
      expect(await snapshot()).toEqual(rows);
      expect(env.mailbox.length).toBe(mails);
      expect(env.calendar.writeCalls).toBe(writes);
      expect(JSON.stringify([...env.calendar.events.entries()])).toBe(events);
    });

    it("two runs never overlap: a second one waits for the first one's lease", async () => {
      const runId = await env.cronStore.startJob(JOB_NAME, JOB_LEASE_SECONDS);
      expect(runId).toBeTruthy();
      expect(await env.job.run()).toEqual({ status: "already_running" });

      // A run that crashed stops blocking once its lease is over.
      await env.db.query("update job_runs set locked_until = now() - interval '1 second'");
      const outcome = await env.job.run();
      expect(outcome.status).toBe("done");
      // The finished run released the lease and stored its report (codes and counts only).
      const { rows } = await env.db.query<{ locked_until: unknown; last_report: Record<string, unknown> }>("select locked_until, last_report from job_runs");
      expect(rows[0].locked_until).toBeNull();
      expect(rows[0].last_report).toMatchObject({ ok: true });
      expect(JSON.stringify(rows[0].last_report)).not.toContain("@");
      // The crashed run finishing late does not release someone else's lease.
      const next = await env.cronStore.startJob(JOB_NAME, JOB_LEASE_SECONDS);
      await env.cronStore.finishJob(JOB_NAME, runId!, (outcome as { report: JobReport }).report);
      expect(next).toBeTruthy();
      expect(await env.job.run()).toEqual({ status: "already_running" });
    });
  });

  it("the retention setting is saved with the other settings", async () => {
    const { toSettingsForm, adminSettingsSchema } = await import("@/lib/admin-settings");
    const form = toSettingsForm(await env.settingsStore.load());
    expect(form.settings.retentionMonths).toBe(12);
    form.settings.retentionMonths = 18;
    await env.settingsStore.save(adminSettingsSchema.parse(form));
    expect((await env.data.loadConfig()).settings.retentionMonths).toBe(18);
  });
});

const ts = (v: unknown) =>
  v instanceof Date ? DateTime.fromJSDate(v).toUTC() : DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true }).toUTC();
