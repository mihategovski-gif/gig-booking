// Admin actions against a real PostgreSQL test database (PGlite, or
// TEST_DATABASE_URL; never DATABASE_URL), with a fake Google Calendar and a
// fake mailbox. Milestone 6 "done when" (accept confirms the event; decline
// deletes it and the slot is offered again), edge cases 2, 3, 4, 5, 7 and 11
// of plan section 13, and the settings transaction.
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAvailabilityRequest } from "@/lib/availability-api";
import { createAvailabilityService } from "@/lib/availability-service";
import type { BookingRequest } from "@/lib/booking-request";
import { CalendarError } from "@/lib/calendar";
import { createCalendarHealth } from "@/lib/calendar-health";
import type { EmailMessage } from "@/lib/email";
import { toSettingsForm, adminSettingsSchema } from "@/lib/admin-settings";
import {
  ADMIN_EMAIL,
  APP_URL,
  BLOCKING_CALENDAR,
  bookingEnv,
  GIGS_CALENDAR,
  SERVICE_ACCOUNT,
  sqlAvailabilityData,
  sqlCalendarStatusStore,
  ts,
} from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";

const DATE = DateTime.now().setZone(ZONE).plus({ days: 30 }).toISODate()!;
const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;

function request(overrides: Partial<BookingRequest> = {}): BookingRequest {
  return {
    acts: ["piano"],
    hours: 2,
    start: iso(local(DATE, "20:00")),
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

describe.skipIf(!available)("admin actions (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t);
  });
  afterEach(async () => {
    await t.close();
  });

  /** Creates a pending web booking and returns its id and code; clears the mailbox. */
  async function pending(overrides: Partial<BookingRequest> = {}) {
    const r = await env.service.createRequest(request(overrides));
    if (r.kind !== "created") throw new Error(`booking not created: ${r.kind}`);
    const row = (await env.booking(r.code))!;
    env.mailbox.length = 0;
    return { id: String(row.id), code: r.code, eventId: String(row.google_event_id) };
  }
  const startsOffered = async (date = DATE, hours = 2) =>
    (await env.availability.dateSlots({ date, hours, acts: ["piano"] }, { fresh: true })).slots.map((s) => s.start);

  describe("accept", () => {
    it("done when: Accept confirms the calendar event and emails the client with the artist's message", async () => {
      const b = await pending();
      const before = DateTime.utc();
      const result = await env.admin.accept(b.id, { message: "  See you there!  " });
      expect(result.ok).toBe(true);

      const row = (await env.booking(b.code))!;
      expect(row.status).toBe("accepted");
      expect(row.artist_message).toBe("See you there!");
      expect(ts(row.decided_at) >= before.minus({ seconds: 1 })).toBe(true);

      // The same event, now confirmed and without "PENDING · ".
      expect(row.google_event_id).toBe(b.eventId);
      expect(env.calendar.updated).toEqual([b.eventId]);
      const event = env.calendar.events.get(b.eventId)!.input;
      expect(event.confirmed).toBe(true);
      expect(event.title).toBe("Пијано · Wedding");
      expect(row.calendar_sync_failed).toBe(false);

      expect(env.mailbox).toHaveLength(1);
      const mail = env.mailbox[0];
      expect(mail.to).toBe("ana@example.com");
      expect(mail.subject).toMatch(/^Your booking is confirmed · /);
      expect(mail.text).toContain("Message from the artist: See you there!");
      expect(mail.text).toContain(`${APP_URL}/en/booking/${b.code}`);
      expect(mail.text).toContain("20:00 – 22:00");
      expect(mail.idempotencyKey).toBe(`booking-${b.id}-accepted`);
    });

    it("edge case 2: accepting a lapsed request errors and changes nothing", async () => {
      const b = await pending();
      await env.db.query("update bookings set expires_at = now() - interval '1 minute' where id = $1", [b.id]);
      const result = await env.admin.accept(b.id, {});
      expect(result).toEqual({ ok: false, status: 409, error: "hold_lapsed" });
      expect((await env.booking(b.code))!.status).toBe("pending");
      expect(env.calendar.updated).toEqual([]);
      expect(env.mailbox).toEqual([]);
    });

    it("refuses a gig that has started, a booking that is not pending, and an unknown id", async () => {
      const b = await pending();
      await env.db.query(
        "update bookings set starts_at = now() - interval '1 hour', ends_at = now() + interval '1 hour', block_range = tstzrange(now() - interval '2 hours', now() + interval '2 hours') where id = $1",
        [b.id],
      );
      expect(await env.admin.accept(b.id, {})).toEqual({ ok: false, status: 409, error: "gig_started" });

      const c = await pending({ start: iso(local(DATE, "10:00")) });
      await env.admin.decline(c.id, {});
      expect(await env.admin.accept(c.id, {})).toEqual({ ok: false, status: 409, error: "not_pending" });
      expect(await env.admin.accept("6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", {})).toEqual({ ok: false, status: 404, error: "not_found" });
    });

    it("edge case 4: an event added after the request triggers the warning; Accept anyway accepts", async () => {
      const b = await pending();
      // The artist puts something on a blocking calendar during the setup time (piano: 30 min before 20:00).
      env.calendar.blocking = [{ start: local(DATE, "19:00"), end: local(DATE, "19:45") }];

      const warned = await env.admin.accept(b.id, {});
      expect(warned).toEqual({
        ok: false,
        status: 409,
        error: "calendar_conflict",
        conflicts: [{ start: iso(local(DATE, "19:00")), end: iso(local(DATE, "19:45")) }],
      });
      expect((await env.booking(b.code))!.status).toBe("pending");
      expect(env.mailbox).toEqual([]);

      const forced = await env.admin.accept(b.id, { force: true });
      expect(forced.ok).toBe(true);
      expect((await env.booking(b.code))!.status).toBe("accepted");
    });

    it("a hand-made Gigs event or a blocked period over the gig also warns; the app's own events do not", async () => {
      const b = await pending();
      // The booking's own (app-created) event is ignored: no warning.
      env.calendar.handMade = [];
      env.calendar.handMade.push({ start: local(DATE, "21:00"), end: local(DATE, "21:30") });
      const r1 = await env.admin.accept(b.id, {});
      expect(r1.ok ? null : r1.error).toBe("calendar_conflict");

      env.calendar.handMade = [];
      await env.db.query("insert into blocked_periods (starts_at, ends_at) values ($1, $2)", [iso(local(DATE, "22:00")), iso(local(DATE, "23:00"))]);
      const r2 = await env.admin.accept(b.id, {}); // teardown 15 min reaches 22:15
      expect(r2.ok ? null : r2.error).toBe("calendar_conflict");
    });

    it("reads the calendar fresh, bypassing the 60-second cache", async () => {
      const b = await pending();
      await env.availability.dateSlots({ date: DATE, hours: 2, acts: ["piano"] }); // fills the cache
      env.calendar.blocking = [{ start: local(DATE, "20:30"), end: local(DATE, "21:00") }];
      const r = await env.admin.accept(b.id, {});
      expect(r.ok ? null : r.error).toBe("calendar_conflict");
    });

    it("503 when the calendar cannot be read; with force it accepts without reading", async () => {
      const b = await pending();
      env.calendar.failReads = new CalendarError("down", "other");
      expect(await env.admin.accept(b.id, {})).toEqual({ ok: false, status: 503, error: "calendar_unavailable" });
      expect((await env.booking(b.code))!.status).toBe("pending");
      expect((await env.admin.accept(b.id, { force: true })).ok).toBe(true);
    });

    it("keeps the acceptance when the calendar write fails, and flags it", async () => {
      const b = await pending();
      env.calendar.failWrites = new CalendarError("no", "permission");
      expect((await env.admin.accept(b.id, {})).ok).toBe(true);
      const row = (await env.booking(b.code))!;
      expect(row.status).toBe("accepted");
      expect(row.calendar_sync_failed).toBe(true);
      expect(env.logs).toContain(`booking ${b.code}: calendar event not updated (permission)`);
      expect(env.mailbox).toHaveLength(1);
    });

    it("re-creates the event if it was deleted by hand in Google", async () => {
      const b = await pending();
      env.calendar.events.delete(b.eventId);
      expect((await env.admin.accept(b.id, {})).ok).toBe(true);
      const row = (await env.booking(b.code))!;
      expect(row.google_event_id).not.toBe(b.eventId);
      expect(env.calendar.events.get(String(row.google_event_id))!.input.confirmed).toBe(true);
    });
  });

  describe("decline", () => {
    it("done when: Decline deletes the event and the slot is offered again", async () => {
      const b = await pending();
      expect(await startsOffered()).not.toContain(iso(local(DATE, "20:00")));

      const result = await env.admin.decline(b.id, { message: "Sorry, I'm away that week." });
      expect(result.ok).toBe(true);
      const row = (await env.booking(b.code))!;
      expect(row.status).toBe("declined");
      expect(row.decided_at).not.toBeNull();
      expect(env.calendar.deleted).toEqual([b.eventId]);
      expect(env.calendar.events.has(b.eventId)).toBe(false);
      expect(row.google_event_id).toBeNull();

      expect(await startsOffered()).toContain(iso(local(DATE, "20:00")));

      expect(env.mailbox).toHaveLength(1);
      expect(env.mailbox[0].to).toBe("ana@example.com");
      expect(env.mailbox[0].subject).toMatch(/^Your request was not accepted · /);
      expect(env.mailbox[0].text).toContain("Message from the artist: Sorry, I'm away that week.");
      expect(env.mailbox[0].text).toContain(`${APP_URL}/en/book`);
      // HTML escapes the artist's text too.
      expect(env.mailbox[0].html).toContain("Sorry, I&#39;m away that week.");
    });

    it("only a pending request can be declined", async () => {
      const b = await pending();
      await env.admin.accept(b.id, {});
      expect(await env.admin.decline(b.id, {})).toEqual({ ok: false, status: 409, error: "not_pending" });
      expect((await env.booking(b.code))!.status).toBe("accepted");
    });

    it("edge case 3: a declined booking whose event failed to delete leaves the slot free; a hand-made event blocks", async () => {
      const b = await pending();
      env.calendar.failWrites = new CalendarError("down", "other");
      expect((await env.admin.decline(b.id, {})).ok).toBe(true);
      const row = (await env.booking(b.code))!;
      expect(row.status).toBe("declined");
      expect(row.calendar_sync_failed).toBe(true); // shown in admin, retried by the hourly job
      expect(env.calendar.events.has(b.eventId)).toBe(true); // still on the calendar ...
      expect(await startsOffered()).toContain(iso(local(DATE, "20:00"))); // ... but it does not block

      env.calendar.handMade = [{ start: local(DATE, "20:00"), end: local(DATE, "22:00") }];
      expect(await startsOffered()).not.toContain(iso(local(DATE, "20:00")));
    });
  });

  describe("cancel", () => {
    it("cancels an accepted gig: event deleted, client told, slot free", async () => {
      const b = await pending();
      await env.admin.accept(b.id, {});
      env.mailbox.length = 0;
      const result = await env.admin.cancel(b.id, { message: "The venue closed." });
      expect(result.ok).toBe(true);
      expect((await env.booking(b.code))!.status).toBe("cancelled");
      expect(env.calendar.deleted).toEqual([b.eventId]);
      expect(env.mailbox.map((m) => m.subject)).toEqual([expect.stringMatching(/^Your booking was cancelled · /)]);
      expect(env.mailbox[0].text).toContain("The venue closed.");
      expect(await startsOffered()).toContain(iso(local(DATE, "20:00")));
    });

    it("edge case 5: cancel is allowed after the gig date (the gig did not happen)", async () => {
      const b = await pending();
      await env.admin.accept(b.id, {});
      // The gig was last night.
      await env.db.query(
        `update bookings set starts_at = now() - interval '12 hours', ends_at = now() - interval '10 hours',
                block_range = tstzrange(now() - interval '13 hours', now() - interval '9 hours') where id = $1`,
        [b.id],
      );
      expect((await env.admin.cancel(b.id, {})).ok).toBe(true);
      const row = (await env.booking(b.code))!;
      expect(row.status).toBe("cancelled");
      // Review requests go only to accepted bookings (milestone 8), so this one never gets one.
      expect(row.review_requested_at).toBeNull();
    });

    it("refuses bookings that are already final", async () => {
      const b = await pending();
      await env.admin.decline(b.id, {});
      expect(await env.admin.cancel(b.id, {})).toEqual({ ok: false, status: 409, error: "not_active" });
    });
  });

  describe("change time (edge case 7)", () => {
    it("moving to a free time works: times, block range, calendar event and client email", async () => {
      const b = await pending({ acts: ["piano"], hours: 3 });
      await env.admin.accept(b.id, {});
      env.mailbox.length = 0;

      const newStart = local(DATE, "16:00");
      const result = await env.admin.changeTime(b.id, { start: iso(newStart), hours: 2.5 });
      expect(result.ok).toBe(true);

      const row = (await env.booking(b.code))!;
      expect(ts(row.starts_at).equals(newStart)).toBe(true);
      expect(ts(row.ends_at).equals(newStart.plus({ minutes: 150 }))).toBe(true);
      // Piano buffers: 30 minutes before, 15 after.
      const [lo, hi] = String(row.block_range_text).slice(2, -2).split('","').map((s) => ts(s));
      expect(lo.equals(newStart.minus({ minutes: 30 }))).toBe(true);
      expect(hi.equals(newStart.plus({ minutes: 165 }))).toBe(true);
      expect(row.status).toBe("accepted");

      const event = env.calendar.events.get(b.eventId)!.input;
      expect(event.start.equals(newStart)).toBe(true);
      expect(event.confirmed).toBe(true);

      expect(env.mailbox).toHaveLength(1);
      expect(env.mailbox[0].subject).toMatch(/^New time for your booking · /);
      expect(env.mailbox[0].text).toMatch(/Previous time: .*20:00 – 23:00/);
      expect(env.mailbox[0].text).toMatch(/New time: .*16:00 – 18:30/);

      // The old time is free again, the new one taken.
      expect(await startsOffered()).toContain(iso(local(DATE, "21:00")));
    });

    it("may overlap its own old time (it ignores itself)", async () => {
      const b = await pending();
      await env.admin.accept(b.id, {});
      expect((await env.admin.changeTime(b.id, { start: iso(local(DATE, "20:30")), hours: 2 })).ok).toBe(true);
    });

    it("moving onto another booking fails, names it, and changes nothing", async () => {
      const a = await pending();
      await env.admin.accept(a.id, {});
      const other = await pending({ start: iso(local(DATE, "14:00")), email: "other@example.com" });
      env.mailbox.length = 0;
      const eventBefore = env.calendar.events.get(a.eventId)!.input;

      const result = await env.admin.changeTime(a.id, { start: iso(local(DATE, "14:30")), hours: 2 });
      expect(result).toEqual({ ok: false, status: 409, error: "slot_taken", clashCode: other.code });

      const row = (await env.booking(a.code))!;
      expect(ts(row.starts_at).equals(local(DATE, "20:00"))).toBe(true);
      expect(ts(row.ends_at).equals(local(DATE, "22:00"))).toBe(true);
      expect(env.calendar.events.get(a.eventId)!.input).toBe(eventBefore);
      expect(env.mailbox).toEqual([]);
    });

    it("a busy calendar at the new time fails and changes nothing", async () => {
      const a = await pending();
      await env.admin.accept(a.id, {});
      env.calendar.blocking = [{ start: local(DATE, "12:00"), end: local(DATE, "13:00") }];
      const result = await env.admin.changeTime(a.id, { start: iso(local(DATE, "12:30")), hours: 2 });
      expect(result.ok ? null : result.error).toBe("calendar_conflict");
      expect(ts((await env.booking(a.code))!.starts_at).equals(local(DATE, "20:00"))).toBe(true);
    });

    it("a lapsed hold does not stop a move; it is expired on the way (edge case 1)", async () => {
      const a = await pending();
      await env.admin.accept(a.id, {});
      const lapsed = await pending({ start: iso(local(DATE, "14:00")), email: "late@example.com" });
      await env.db.query("update bookings set expires_at = now() - interval '1 minute' where id = $1", [lapsed.id]);
      env.mailbox.length = 0;
      expect((await env.admin.changeTime(a.id, { start: iso(local(DATE, "14:00")), hours: 2 })).ok).toBe(true);
      expect((await env.booking(lapsed.code))!.status).toBe("expired");
      expect(env.mailbox.map((m) => m.to).sort()).toEqual(["ana@example.com", "late@example.com"]);
    });

    it("only accepted gigs move, and only into the future", async () => {
      const p = await pending();
      expect(await env.admin.changeTime(p.id, { start: iso(local(DATE, "12:00")), hours: 2 })).toEqual({
        ok: false,
        status: 409,
        error: "not_accepted",
      });
      await env.admin.accept(p.id, {});
      const past = await env.admin.changeTime(p.id, { start: iso(DateTime.utc().minus({ hours: 1 })), hours: 2 });
      expect(past.ok ? null : past.status).toBe(400);
    });
  });

  describe("edge case 11: calendar access lost", () => {
    /** A server instance: its own availability service and cache, the shared database. */
    function instance(clock: { now: DateTime }, mailbox: EmailMessage[]) {
      const health = createCalendarHealth({
        store: sqlCalendarStatusStore(env.db),
        sendEmail: async (m) => void mailbox.push(m),
        adminEmails: [ADMIN_EMAIL],
        appUrl: APP_URL,
        serviceAccountEmail: SERVICE_ACCOUNT,
        now: () => clock.now,
        log: () => {},
      });
      return createAvailabilityService({ data: sqlAvailabilityData(env.db), calendar: env.calendar, health, now: () => clock.now });
    }

    it("a revoked share yields one email, the admin banner and the public 'can't load' answer", async () => {
      const clock = { now: DateTime.utc() };
      const mailbox: EmailMessage[] = [];
      const one = instance(clock, mailbox);
      const two = instance(clock, mailbox);
      const query = new URLSearchParams({ date: DATE, hours: "2", acts: "piano" });

      // The artist stops sharing the blocking calendar: Google answers "not found" for it.
      env.calendar.failReads = new CalendarError("Free/busy failed: notFound", "not_found", BLOCKING_CALENDAR);

      // Many reads, from two server instances, at the same moment and over the next hours.
      const results = await Promise.all([
        handleAvailabilityRequest(query, () => one, () => {}),
        handleAvailabilityRequest(query, () => two, () => {}),
        handleAvailabilityRequest(new URLSearchParams({ month: DATE.slice(0, 7), hours: "2", acts: "piano" }), () => one, () => {}),
      ]);
      clock.now = clock.now.plus({ hours: 5 });
      results.push(await handleAvailabilityRequest(query, () => two, () => {}));

      // Public: 503, which the booking page shows as "Availability can't be loaded right now".
      for (const r of results) expect(r).toEqual({ status: 503, body: { error: "availability_unavailable" } });

      // One email to the artist.
      expect(mailbox).toHaveLength(1);
      const mail = mailbox[0];
      expect(mail.to).toBe(ADMIN_EMAIL);
      expect(mail.subject).toBe("Сајтот не може да го прочита вашиот календар");
      expect(mail.text).toContain(BLOCKING_CALENDAR);
      expect(mail.text).toContain("не постои или повеќе не е споделен");
      expect(mail.text).toContain(SERVICE_ACCOUNT);
      expect(mail.text).toContain("„See only free/busy (hide details)“"); // the blocking calendar's permission
      expect(mail.text).toContain(`${APP_URL}/admin`);

      // The banner's data.
      const status = await env.calendarStatus.get();
      expect(status.failureKind).toBe("not_found");
      expect(status.calendarId).toBe(BLOCKING_CALENDAR);

      // Still failing 25 hours after the email: one more.
      clock.now = clock.now.plus({ hours: 20 });
      await handleAvailabilityRequest(query, () => one, () => {});
      expect(mailbox).toHaveLength(2);
    });

    it("access back: the banner clears; failing again the same day sends no second email", async () => {
      const clock = { now: DateTime.utc() };
      const mailbox: EmailMessage[] = [];
      const svc = instance(clock, mailbox);
      const read = () => svc.dateSlots({ date: DATE, hours: 2, acts: ["piano"] }, { fresh: true });

      env.calendar.failReads = new CalendarError("No permission", "permission", GIGS_CALENDAR);
      await expect(read()).rejects.toBeInstanceOf(CalendarError);
      expect(mailbox).toHaveLength(1);
      expect(mailbox[0].text).toContain("„Make changes to events“"); // the Gigs calendar's permission

      env.calendar.failReads = null;
      await read();
      expect((await env.calendarStatus.get()).failureKind).toBeNull();

      clock.now = clock.now.plus({ hours: 2 });
      env.calendar.failReads = new CalendarError("No permission", "permission", GIGS_CALENDAR);
      await expect(read()).rejects.toBeInstanceOf(CalendarError);
      expect((await env.calendarStatus.get()).failureKind).toBe("permission");
      expect(mailbox).toHaveLength(1);
    });

    it("network failures and Google outages do not email or show the banner", async () => {
      const clock = { now: DateTime.utc() };
      const mailbox: EmailMessage[] = [];
      const svc = instance(clock, mailbox);
      env.calendar.failReads = new CalendarError("Google Calendar request failed: HTTP 503", "other");
      await expect(svc.dateSlots({ date: DATE, hours: 2, acts: ["piano"] }, { fresh: true })).rejects.toBeInstanceOf(CalendarError);
      expect(mailbox).toEqual([]);
      expect((await env.calendarStatus.get()).failureKind).toBeNull();
    });

    it("also on Accept: a failing fresh read records the failure", async () => {
      const b = await pending();
      env.calendar.failReads = new CalendarError("No permission", "permission", BLOCKING_CALENDAR);
      expect(await env.admin.accept(b.id, {})).toEqual({ ok: false, status: 503, error: "calendar_unavailable" });
      expect((await env.calendarStatus.get()).failureKind).toBe("permission");
      expect(env.mailbox.filter((m) => m.to === ADMIN_EMAIL)).toHaveLength(1);
    });
  });

  describe("settings", () => {
    it("saves settings, hours and acts in one transaction and reads them back", async () => {
      const form = toSettingsForm(await env.settingsStore.load());
      form.settings.minNoticeHours = 72;
      form.settings.socialLinks = [
        { platform: "Instagram", url: "https://instagram.com/artist" },
        { platform: "TikTok", url: "" },
      ];
      form.settings.serviceArea = "Скопје";
      form.bookableHours[6] = { ...form.bookableHours[6], isClosed: true };
      form.bookableHours[0] = { ...form.bookableHours[0], opensAt: "18:00", closesAt: "01:30" };
      expect(form.acts.map((a) => a.id)).toEqual(["piano"]);
      form.acts[0] = { ...form.acts[0], setupMin: 120, descriptionEn: "Jazz standards over dinner" };

      const parsed = adminSettingsSchema.parse(form);
      await env.settingsStore.save(parsed);
      const saved = toSettingsForm(await env.settingsStore.load());
      expect(saved.settings.minNoticeHours).toBe(72);
      expect(saved.settings.socialLinks).toEqual([{ platform: "Instagram", url: "https://instagram.com/artist" }]);
      expect(saved.settings.serviceArea).toBe("Скопје");
      expect(saved.settings.gigsCalendarId).toBe(GIGS_CALENDAR);
      expect(saved.bookableHours[6].isClosed).toBe(true);
      expect(saved.bookableHours[0]).toEqual({ weekday: 1, opensAt: "18:00", closesAt: "01:30", isClosed: false });
      expect(saved.acts.find((a) => a.id === "piano")).toMatchObject({ setupMin: 120, descriptionEn: "Jazz standards over dinner" });
    });

    it("all or nothing: a bad act leaves the settings unchanged", async () => {
      const form = toSettingsForm(await env.settingsStore.load());
      form.settings.minNoticeHours = 12;
      form.acts.push({ ...form.acts[0], id: "sax" });
      await expect(env.settingsStore.save(adminSettingsSchema.parse(form))).rejects.toThrow();
      expect((await env.settingsStore.load()).settings.minNoticeHours).toBe(48);
    });

    it("only the server role may run the new functions", async () => {
      for (const fn of [
        "record_calendar_failure(text, text, timestamptz)",
        "record_calendar_ok(timestamptz)",
        "change_booking_time(uuid, timestamptz, timestamptz, tstzrange)",
        "update_admin_settings(jsonb, jsonb, jsonb)",
      ]) {
        const { rows } = await env.db.query<{ ok: boolean }>(`select has_function_privilege('public', '${fn}', 'execute') as ok`);
        expect(rows[0].ok, fn).toBe(false);
      }
    });
  });
});
