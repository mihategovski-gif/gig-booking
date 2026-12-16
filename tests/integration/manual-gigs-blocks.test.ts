// Manual gigs (plan section 19) and blocked dates (section 20) against a real
// PostgreSQL test database (PGlite, or TEST_DATABASE_URL; never DATABASE_URL),
// with a fake Google Calendar and a fake mailbox.
//
// Milestone 9 "done when" (a manual gig blocks its slot publicly and appears
// on the Gigs calendar; a blocked period removes its dates from the public
// calendar), edge cases 13 to 16 of section 13, and the feature tests of
// section 16: a manual gig without an email gets no review request and sends
// no client emails. (A blocked whole day on clock-change dates is a unit test
// in tests/unit/blocks.test.ts, so it does not depend on today's date.)
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ManualGigInput } from "@/lib/admin-bookings";
import type { BookingRequest } from "@/lib/booking-request";
import { APP_URL, bookingEnv, ts } from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";

const DATE = DateTime.now().setZone(ZONE).plus({ days: 30 }).toISODate()!;
const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;
const dayAfter = (date: string, n = 1) => DateTime.fromISO(date, { zone: ZONE }).plus({ days: n }).toISODate()!;

function webRequest(overrides: Partial<BookingRequest> = {}): BookingRequest {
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

function gig(overrides: Partial<ManualGigInput> = {}): ManualGigInput {
  return {
    acts: ["piano"],
    start: iso(local(DATE, "20:00")),
    hours: 2,
    clientName: "Marko Nikolov",
    email: null,
    phone: null,
    eventType: "Birthday",
    venueName: "Old Town Bar",
    venueAddress: null,
    guests: null,
    notes: null,
    locale: "en",
    ...overrides,
  };
}

describe.skipIf(!available)("manual gigs and blocked dates (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t);
  });
  afterEach(async () => {
    await t.close();
  });

  /** A web request, optionally accepted. Clears the mailbox and the calendar's call counters. */
  async function webBooking(overrides: Partial<BookingRequest> = {}, accept = false) {
    const r = await env.service.createRequest(webRequest(overrides));
    if (r.kind !== "created") throw new Error(`booking not created: ${r.kind}`);
    const id = String((await env.booking(r.code))!.id);
    if (accept) {
      const a = await env.admin.accept(id, {});
      if (!a.ok) throw new Error("not accepted");
    }
    env.mailbox.length = 0;
    env.calendar.writeCalls = 0;
    return { id, code: r.code };
  }

  async function addGig(overrides: Partial<ManualGigInput> = {}) {
    const r = await env.admin.createManualGig(gig(overrides));
    if (!r.ok) throw new Error(`manual gig not added: ${JSON.stringify(r)}`);
    return r.booking;
  }

  const startsOffered = async (date = DATE, hours = 2, acts = ["piano"]) =>
    (await env.availability.dateSlots({ date, hours, acts }, { fresh: true })).slots.map((s) => s.start);
  const labelsOffered = async (date: string, hours: number, acts = ["piano"]) =>
    (await env.availability.dateSlots({ date, hours, acts }, { fresh: true })).slots.map((s) => s.label);

  // -------------------------------------------------------------------------
  // Manual gigs
  // -------------------------------------------------------------------------

  describe("manual gigs (section 19)", () => {
    it("done when: a manual gig blocks its slot publicly and gets a confirmed event on the Gigs calendar", async () => {
      expect(await startsOffered()).toContain(iso(local(DATE, "20:00")));
      const before = DateTime.utc();

      const b = await addGig({ email: "marko@example.com", sendConfirmation: true, guests: 40, notes: "Jazz standards" });
      const row = (await env.booking(b.code))!;
      expect(row.source).toBe("manual");
      expect(row.status).toBe("accepted");
      expect(ts(row.decided_at) >= before.minus({ seconds: 1 })).toBe(true);
      expect(ts(row.expires_at) >= before.minus({ seconds: 1 })).toBe(true);
      expect(ts(row.expires_at) <= DateTime.utc().plus({ seconds: 1 })).toBe(true);
      // Piano buffers, as for a website booking: 30 minutes before, 15 after.
      expect(row.block_range_text).toBe(
        `["${local(DATE, "19:30").toFormat("yyyy-MM-dd HH:mm:ss")}+00","${local(DATE, "22:15").toFormat("yyyy-MM-dd HH:mm:ss")}+00")`,
      );
      expect(row.act_ids).toEqual(["piano"]);
      expect(b.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/);

      // A confirmed event with the bookingId tag, without "PENDING · ".
      expect(row.google_event_id).toBeTruthy();
      const event = env.calendar.events.get(String(row.google_event_id))!.input;
      expect(event.confirmed).toBe(true);
      expect(event.bookingId).toBe(row.id);
      expect(event.title).toBe("Пијано · Birthday");
      expect(event.location).toBe("Old Town Bar");
      expect(event.description).toContain("Marko Nikolov");
      expect(row.calendar_sync_failed).toBe(false);

      // The public site no longer offers it, or anything that would touch its
      // block range 19:30–22:15 with its own setup and pack-down.
      const offered = await startsOffered();
      for (const time of ["17:30", "18:00", "20:00", "21:30", "22:30"]) expect(offered).not.toContain(iso(local(DATE, time)));
      expect(offered).toContain(iso(local(DATE, "17:00"))); // ends 19:00, pack-down to 19:15
      expect(offered).toContain(iso(local(DATE, "23:00"))); // setup from 22:30

      // The client gets the confirmation (box ticked, email given), in English; the artist gets nothing.
      expect(env.mailbox).toHaveLength(1);
      const mail = env.mailbox[0];
      expect(mail.to).toBe("marko@example.com");
      expect(mail.subject).toMatch(/^Your booking is confirmed · /);
      expect(mail.text).toContain("This confirms the booking you agreed with the artist.");
      expect(mail.text).toContain(`Booking code: ${b.code}`);
      expect(mail.text).toContain("20:00 – 22:00");
      expect(mail.text).toContain(`${APP_URL}/en/booking/${b.code}`);
      expect(mail.idempotencyKey).toBe(`booking-${row.id}-manual-confirmation`);
    });

    it("edge case 13: a manual gig over an accepted booking returns 409 slot_taken naming it; there is no override", async () => {
      const web = await webBooking({}, true); // accepted, 20:00–22:00 piano
      const bookingsBefore = await env.count();

      // Overlaps only the web booking's pack-down (22:00–22:15): still refused.
      for (const force of [false, true]) {
        const r = await env.admin.createManualGig(gig({ start: iso(local(DATE, "22:30")), hours: 1, force }));
        expect(r).toEqual({ ok: false, status: 409, error: "slot_taken", clashCode: web.code });
      }
      // A busy Google event as well: the booking clash still comes first, so
      // "Add anyway" is never offered for a gig that cannot be added.
      env.calendar.handMade = [{ start: local(DATE, "22:30"), end: local(DATE, "23:30") }];
      const reads = env.calendar.reads;
      expect(await env.admin.createManualGig(gig({ start: iso(local(DATE, "22:30")), hours: 1 }))).toMatchObject({ error: "slot_taken", clashCode: web.code });
      expect(env.calendar.reads).toBe(reads);

      expect(await env.count()).toBe(bookingsBefore);
      expect((await env.booking(web.code))!.status).toBe("accepted");
      expect(env.calendar.writeCalls).toBe(0);
      expect(env.mailbox).toEqual([]);

      // The database refuses it on its own too (the check before it is only for a quick answer).
      const direct = await env.adminStore.insertManualGig({
        code: "MANUAL2345",
        startsAt: local(DATE, "21:00"),
        endsAt: local(DATE, "23:00"),
        blockRange: { start: local(DATE, "20:30"), end: local(DATE, "23:15") },
        clientName: "X",
        email: null,
        phone: null,
        eventType: "X",
        venueName: "X",
        venueAddress: null,
        guests: null,
        notes: null,
        locale: "mk",
        actIds: ["piano"],
      });
      expect(direct).toEqual({ result: "slot_taken", clashCode: web.code, expired: [] });
      expect(await env.count()).toBe(bookingsBefore);
    });

    it("a live pending request blocks a manual gig too; a lapsed one does not and is expired (edge case 1)", async () => {
      const live = await webBooking();
      expect(await env.admin.createManualGig(gig({ force: true }))).toMatchObject({ status: 409, error: "slot_taken", clashCode: live.code });

      await env.db.query("update bookings set expires_at = now() - interval '1 minute' where id = $1", [live.id]);
      const b = await addGig();
      expect((await env.booking(b.code))!.status).toBe("accepted");
      expect((await env.booking(live.code))!.status).toBe("expired");
      // The lapsed request's event is deleted and its client told, as for any expiry.
      expect((await env.booking(live.code))!.google_event_id).toBeNull();
      expect(env.mailbox.map((m) => [m.to, m.subject.split(" · ")[0]])).toEqual([["ana@example.com", "Your request has lapsed"]]);
    });

    it("edge case 14: a hand-made Google event in the way returns calendar_conflict; with force the gig is added", async () => {
      // The artist already typed the gig into the Gigs calendar by hand.
      env.calendar.handMade = [{ start: local(DATE, "20:00"), end: local(DATE, "22:00") }];

      const warned = await env.admin.createManualGig(gig());
      expect(warned).toEqual({
        ok: false,
        status: 409,
        error: "calendar_conflict",
        conflicts: [{ start: iso(local(DATE, "20:00")), end: iso(local(DATE, "22:00")) }],
      });
      expect(await env.count()).toBe(0);
      expect(env.calendar.writeCalls).toBe(0);

      const b = await addGig({ force: true });
      const row = (await env.booking(b.code))!;
      expect(row.status).toBe("accepted");
      expect(row.source).toBe("manual");
      expect(env.calendar.events.get(String(row.google_event_id))!.input.confirmed).toBe(true);
    });

    it("a blocking calendar's busy time or a blocked period also warns; Add anyway adds it", async () => {
      env.calendar.blocking = [{ start: local(DATE, "19:00"), end: local(DATE, "19:45") }]; // during the setup
      expect(await env.admin.createManualGig(gig())).toMatchObject({ status: 409, error: "calendar_conflict" });
      env.calendar.blocking = [];

      await env.blocks.create({ fromDate: DATE, toDate: DATE, wholeDays: true });
      const warned = await env.admin.createManualGig(gig());
      expect(warned).toEqual({
        ok: false,
        status: 409,
        error: "calendar_conflict",
        conflicts: [{ start: iso(local(DATE, "00:00")), end: iso(local(dayAfter(DATE), "00:00")) }],
      });
      expect((await addGig({ force: true })).status).toBe("accepted");
    });

    it("is not bound to bookable hours, minimum notice, horizon or slot step; any start minute is allowed", async () => {
      const tomorrow = DateTime.now().setZone(ZONE).plus({ days: 1 }).toISODate()!;
      const early = await addGig({ start: iso(local(tomorrow, "04:17")), hours: 1.25 }); // within 48 h notice, before 10:00
      expect(early.start.toMillis()).toBe(local(tomorrow, "04:17").toMillis());
      expect(early.end.toMillis()).toBe(local(tomorrow, "05:32").toMillis());

      const far = DateTime.now().setZone(ZONE).plus({ days: 700 }).toISODate()!; // beyond the 540-day horizon
      expect((await addGig({ start: iso(local(far, "20:00")) })).status).toBe("accepted");
    });

    it("a gig in the past is recorded without a calendar event, and then gets a review request when it has an email", async () => {
      const past = DateTime.now().setZone(ZONE).minus({ days: 10 }).toISODate()!;
      const b = await addGig({ start: iso(local(past, "20:00")), email: "past@example.com" });
      const row = (await env.booking(b.code))!;
      expect(row.status).toBe("accepted");
      expect(row.google_event_id).toBeNull();
      expect(row.calendar_sync_failed).toBe(false);
      expect(env.calendar.writeCalls).toBe(0);
      expect(env.mailbox).toEqual([]); // the confirmation box was not ticked

      // Section 11, step 8: manual gigs get a review request when they have an email.
      const outcome = await env.job.run();
      if (outcome.status !== "done" || !outcome.report.reviewRequests.ok) throw new Error("job did not run");
      expect(outcome.report.reviewRequests.sent).toEqual([b.code]);
      expect(env.mailbox.map((m) => m.to)).toEqual(["past@example.com"]);
      // The job does not try to put a past gig on the calendar either.
      expect(env.calendar.writeCalls).toBe(0);
    });

    it("section 16: a manual gig without an email gets no review request and sends no client emails", async () => {
      // The confirmation needs an email.
      expect(await env.admin.createManualGig(gig({ sendConfirmation: true }))).toMatchObject({ status: 400, error: "invalid_request" });

      const future = await addGig();
      const past = await addGig({ start: iso(local(DateTime.now().setZone(ZONE).minus({ days: 3 }).toISODate()!, "20:00")) });

      const moved = await env.admin.changeTime(future.id, { start: iso(local(DATE, "17:00")), hours: 2 });
      expect(moved.ok).toBe(true);
      expect((await env.admin.cancel(future.id, { message: "Called off" })).ok).toBe(true);

      const outcome = await env.job.run();
      if (outcome.status !== "done" || !outcome.report.reviewRequests.ok) throw new Error("job did not run");
      expect(outcome.report.reviewRequests.sent).toEqual([]);
      expect((await env.booking(past.code))!.review_requested_at).toBeNull();
      expect((await env.booking(past.code))!.review_token_hash).toBeNull();

      // Not one email to anyone: no confirmation, no time change, no cancellation, no review request.
      expect(env.mailbox).toEqual([]);
    });

    it("with an email but the box not ticked, no confirmation is sent; a later change of time is", async () => {
      const b = await addGig({ email: "marko@example.com" });
      expect(env.mailbox).toEqual([]);
      await env.admin.changeTime(b.id, { start: iso(local(DATE, "17:00")), hours: 2 });
      expect(env.mailbox.map((m) => [m.to, m.subject.split(" · ")[0]])).toEqual([["marko@example.com", "New time for your booking"]]);
    });

    it("refuses an unknown act; the calendar cannot be read: 503 and nothing is stored", async () => {
      expect(await env.admin.createManualGig(gig({ acts: ["harp"] }))).toMatchObject({ status: 400, error: "invalid_request" });
      env.calendar.failReads = new (await import("@/lib/calendar")).CalendarError("down", "other");
      expect(await env.admin.createManualGig(gig())).toEqual({ ok: false, status: 503, error: "calendar_unavailable" });
      expect(await env.count()).toBe(0);
    });

    it("the manual gig appears in admin as manual, and its status page data works as usual", async () => {
      const b = await addGig({ email: "marko@example.com" });
      const listed = await env.admin.list(["accepted"]);
      expect(listed.map((x) => [x.code, x.source])).toEqual([[b.code, "manual"]]);
      const { publicBooking } = await import("@/lib/booking-status");
      const view = publicBooking(
        {
          code: b.code,
          status: b.status,
          actIds: b.actIds,
          start: b.start,
          end: b.end,
          expiresAt: b.expiresAt,
          eventType: b.eventType,
          venueName: b.venueName,
          email: b.email,
          artistMessage: b.artistMessage,
          locale: b.locale,
          cancelledBy: b.cancelledBy,
        },
        DateTime.utc(),
      );
      expect(view.status).toBe("accepted");
      expect(view.answerBy).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Blocked dates
  // -------------------------------------------------------------------------

  describe("blocked dates (section 20)", () => {
    it("done when: a blocked period removes its dates from the public calendar; deleting it brings them back", async () => {
      const month = DATE.slice(0, 7);
      const monthView = async () => (await env.availability.monthAvailability({ month, hours: 2, acts: ["piano"] })).dates;
      expect((await monthView())[DATE]).toBe(true);

      const r = await env.blocks.create({ fromDate: DATE, toDate: dayAfter(DATE), wholeDays: true, note: "Holiday" });
      if (!r.ok) throw new Error("block not saved");
      expect(r.block.start.toMillis()).toBe(local(DATE, "00:00").toMillis());
      expect(r.block.end.toMillis()).toBe(local(dayAfter(DATE, 2), "00:00").toMillis());
      expect(r.form).toEqual({ fromDate: DATE, toDate: dayAfter(DATE), wholeDays: true, startTime: null, endTime: null });
      expect(r.block.note).toBe("Holiday");

      const dates = await monthView();
      if (dayAfter(DATE).startsWith(month)) expect(dates[dayAfter(DATE)]).toBe(false);
      expect(dates[DATE]).toBe(false);
      expect(await startsOffered(DATE)).toEqual([]);
      expect(await startsOffered(dayAfter(DATE))).toEqual([]);
      expect((await startsOffered(dayAfter(DATE, 2))).length).toBeGreaterThan(0);

      expect(await env.blocks.remove(r.block.id)).toEqual({ ok: true });
      expect((await monthView())[DATE]).toBe(true);
      expect(await env.blocks.remove(r.block.id)).toEqual({ ok: false, status: 404, error: "not_found" });
    });

    it("edge case 15: a block over existing bookings is allowed and lists them; the bookings are unchanged", async () => {
      const accepted = await webBooking({}, true); // 20:00–22:00
      const pending = await webBooking({ start: iso(local(DATE, "12:00")), email: "eva@example.com" });
      const manual = await addGig({ start: iso(local(DATE, "15:00")), hours: 1 });
      const lapsed = await webBooking({ start: iso(local(dayAfter(DATE), "12:00")), email: "lapsed@example.com" });
      await env.db.query("update bookings set expires_at = now() - interval '1 minute' where id = $1", [lapsed.id]);
      const before = await env.db.query<Record<string, unknown>>("select id, status, starts_at, ends_at, block_range::text as r, google_event_id from bookings order by id");
      env.calendar.writeCalls = 0;
      env.mailbox.length = 0;

      const r = await env.blocks.create({ fromDate: DATE, toDate: dayAfter(DATE), wholeDays: true });
      if (!r.ok) throw new Error("block not saved");
      // Listed soonest first; the lapsed hold is free, so it is not listed.
      expect(r.overlapping.map((b) => [b.code, b.status, b.source])).toEqual([
        [pending.code, "pending", "web"],
        [manual.code, "accepted", "manual"],
        [accepted.code, "accepted", "web"],
      ]);
      expect((await env.blocks.list()).map((d) => d.overlapping.map((b) => b.code))).toEqual([[pending.code, manual.code, accepted.code]]);

      // Nothing about the bookings changed: no status, time, event, email.
      const after = await env.db.query<Record<string, unknown>>("select id, status, starts_at, ends_at, block_range::text as r, google_event_id from bookings order by id");
      expect(after.rows).toEqual(before.rows);
      expect(env.calendar.writeCalls).toBe(0);
      expect(env.mailbox).toEqual([]);

      // No new slots inside the period, even where no booking is.
      expect(await startsOffered(DATE, 1)).toEqual([]);
      expect(await startsOffered(DATE, 4)).toEqual([]);
      // Cancelling a booking inside it frees nothing: the block still holds the time.
      await env.admin.cancel(accepted.id, {});
      expect(await startsOffered(DATE, 1)).toEqual([]);
      expect((await env.booking(pending.code))!.status).toBe("pending");
    });

    it("edge case 16: a whole blocked day stops a 22:00 to 02:00 gig the evening before", async () => {
      const blocked = dayAfter(DATE);
      // 4-hour piano gig on DATE: piano pack-down is 15 minutes.
      expect(await labelsOffered(DATE, 4)).toContain("22:00 – 02:00");

      const r = await env.blocks.create({ fromDate: blocked, toDate: blocked, wholeDays: true });
      expect(r.ok).toBe(true);
      const labels = await labelsOffered(DATE, 4);
      expect(labels).not.toContain("22:00 – 02:00");
      expect(labels).not.toContain("20:00 – 00:00"); // its pack-down runs to 00:15
      // The last start left ends, pack-down included, by local midnight.
      expect(labels.at(-1)).toBe("19:30 – 23:30");
      // The day after the block is untouched.
      expect((await labelsOffered(dayAfter(blocked), 4))[0]).toBe("10:00 – 14:00");
    });

    it("a block with times runs from the start time on the first day to the end time on the last; edit and delete", async () => {
      const r = await env.blocks.create({ fromDate: DATE, toDate: DATE, wholeDays: false, startTime: "10:00", endTime: "14:00" });
      if (!r.ok) throw new Error("block not saved");
      expect(r.form).toEqual({ fromDate: DATE, toDate: DATE, wholeDays: false, startTime: "10:00", endTime: "14:00" });
      let offered = await startsOffered(DATE, 1);
      expect(offered).not.toContain(iso(local(DATE, "13:30")));
      expect(offered).toContain(iso(local(DATE, "14:30"))); // piano setup 30 min starts at 14:00
      expect(offered).not.toContain(iso(local(DATE, "14:00")));

      const edited = await env.blocks.update(r.block.id, { fromDate: DATE, toDate: dayAfter(DATE), wholeDays: false, startTime: "18:00", endTime: "09:00", note: "  Trip  " });
      if (!edited.ok) throw new Error("block not edited");
      expect(edited.block.start.toMillis()).toBe(local(DATE, "18:00").toMillis());
      expect(edited.block.end.toMillis()).toBe(local(dayAfter(DATE), "09:00").toMillis());
      expect(edited.block.note).toBe("Trip");
      offered = await startsOffered(DATE, 1);
      expect(offered).toContain(iso(local(DATE, "10:00")));
      expect(offered).not.toContain(iso(local(DATE, "18:00")));

      expect(await env.blocks.update("6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", { fromDate: DATE, toDate: DATE, wholeDays: true })).toEqual({
        ok: false,
        status: 404,
        error: "not_found",
      });
    });

    it("blocks are never written to Google Calendar, and every change clears the availability cache", async () => {
      const eventsBefore = new Map(env.calendar.events);
      const r = await env.blocks.create({ fromDate: DATE, toDate: DATE, wholeDays: true, note: "Private" });
      if (!r.ok) throw new Error("block not saved");
      await env.blocks.update(r.block.id, { fromDate: DATE, toDate: dayAfter(DATE), wholeDays: true });
      await env.blocks.remove(r.block.id);
      expect(env.calendar.writeCalls).toBe(0);
      expect(env.calendar.events).toEqual(eventsBefore);
      expect(env.cacheClears()).toBe(3);
    });

    it("lists current and upcoming blocks only, soonest first; refuses a block that has already ended", async () => {
      await env.db.query("insert into blocked_periods (starts_at, ends_at, note) values (now() - interval '3 days', now() - interval '2 days', 'old')");
      await env.db.query("insert into blocked_periods (starts_at, ends_at, note) values (now() - interval '1 hour', now() + interval '1 hour', 'now')");
      await env.blocks.create({ fromDate: dayAfter(DATE), toDate: dayAfter(DATE), wholeDays: true, note: "later" });
      await env.blocks.create({ fromDate: DATE, toDate: DATE, wholeDays: true, note: "sooner" });
      expect((await env.blocks.list()).map((d) => d.block.note)).toEqual(["now", "sooner", "later"]);

      const yesterday = DateTime.now().setZone(ZONE).minus({ days: 1 }).toISODate()!;
      expect(await env.blocks.create({ fromDate: yesterday, toDate: yesterday, wholeDays: true })).toMatchObject({ status: 400, error: "invalid_request" });
    });
  });
});
