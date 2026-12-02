// Booking creation against a real PostgreSQL test database (PGlite, or
// TEST_DATABASE_URL; never DATABASE_URL) with a fake calendar and mailbox.
// Edge cases 1, 2, 8, 9 and 12 of plan section 13.
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AvailabilityInputError } from "@/lib/availability-service";
import type { BookingRequest } from "@/lib/booking-request";
import { CODE_ALPHABET } from "@/lib/bookings";
import { bookingEventResource, CalendarError } from "@/lib/calendar";
import { ADMIN_EMAIL, APP_URL, bookingEnv, GIGS_CALENDAR, sqlBookingStore, ts } from "../helpers/booking-env";
import { openSecondConnection, openTestDb, testDbAvailable, testDbKind, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";

// Real time: the database's now() decides which holds have lapsed.
const DATE = DateTime.now().setZone(ZONE).plus({ days: 30 }).toISODate()!;
const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;

function request(overrides: Partial<BookingRequest> = {}): BookingRequest {
  return {
    acts: ["piano"],
    hours: 4,
    start: iso(local(DATE, "20:00")),
    clientName: "Ana Petrovska",
    email: "ana@example.com",
    phone: "+389 70 123 456",
    eventType: "Wedding",
    venueName: "Lake Hotel",
    venueAddress: "Quay 1, Ohrid",
    guests: 180,
    notes: "First dance at 21:00",
    locale: "en",
    consent: true,
    website: "",
    ...overrides,
  };
}

describe.skipIf(!available)("booking creation (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t);
  });
  afterEach(async () => {
    await t.close();
  });

  it("creates a pending booking with its acts, buffers and hold, a tentative Gigs event and both emails", async () => {
    const before = DateTime.utc();
    const result = await env.service.createRequest(request());
    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    expect(result.code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{10}$`));
    expect(result.statusUrl).toBe(`/en/booking/${result.code}`);

    const row = (await env.booking(result.code))!;
    const start = local(DATE, "20:00");
    expect(row.status).toBe("pending");
    expect(row.source).toBe("web");
    expect(ts(row.starts_at).equals(start)).toBe(true);
    expect(ts(row.ends_at).equals(start.plus({ hours: 4 }))).toBe(true);
    // Piano buffers: 30 minutes before and 15 after.
    const [lo, hi] = String(row.block_range_text).slice(2, -2).split('","').map((s) => ts(s));
    expect(lo.equals(start.minus({ minutes: 30 }))).toBe(true);
    expect(hi.equals(start.plus({ hours: 4, minutes: 15 }))).toBe(true);
    // 30 days ahead: the 72-hour pending expiry applies, not the 24-hour cutoff.
    const expires = ts(row.expires_at);
    expect(expires >= before.plus({ hours: 72 }) && expires <= DateTime.utc().plus({ hours: 72 })).toBe(true);
    expect(row.act_ids).toEqual(["piano"]);
    expect(row.guests).toBe(180);
    expect(row.locale).toBe("en");

    // The tentative event on the Gigs calendar, tagged with the booking id.
    expect(row.google_event_id).toBe("evt1");
    expect(row.calendar_sync_failed).toBe(false);
    const event = env.calendar.events.get("evt1")!;
    expect(event.calendarId).toBe(GIGS_CALENDAR);
    const resource = bookingEventResource(event.input);
    expect(resource.summary).toBe("PENDING · Пијано · Wedding");
    expect(resource.status).toBe("tentative");
    expect(resource.extendedProperties?.private?.bookingId).toBe(row.id);
    expect(resource.location).toBe("Lake Hotel, Quay 1, Ohrid");
    expect(resource.description).toContain("Ana Petrovska");
    expect(resource.description).toContain("+389 70 123 456");
    expect(resource.description).toContain(`${APP_URL}/admin#booking-${result.code}`);
    expect(resource.start?.timeZone).toBe(ZONE);
    expect(DateTime.fromISO(resource.start!.dateTime!).toMillis()).toBe(start.toMillis());
    expect(DateTime.fromISO(resource.end!.dateTime!).toMillis()).toBe(start.plus({ hours: 4 }).toMillis());

    // Both emails: the artist's in Macedonian, the client's in the booking's language.
    expect(env.mailbox.map((m) => m.to).sort()).toEqual([ADMIN_EMAIL, "ana@example.com"].sort());
    const artist = env.mailbox.find((m) => m.to === ADMIN_EMAIL)!;
    expect(artist.subject).toMatch(/^Ново барање: Пијано · /);
    expect(artist.text).toContain(`${APP_URL}/admin#booking-${result.code}`);
    expect(artist.text).toContain("ana@example.com");
    const client = env.mailbox.find((m) => m.to === "ana@example.com")!;
    expect(client.subject).toMatch(/^Your request has been received · /);
    expect(client.text).toContain(`${APP_URL}/en/booking/${result.code}`);
    expect(client.text).toContain("20:00 – 00:00");
    expect(client.text).toContain("This is a request, not yet a confirmed booking.");
  });

  it("edge case 12: two requests for the same slot at once give one booking and one slot_taken", async () => {
    const [a, b] = await Promise.all([
      env.service.createRequest(request({ email: "first@example.com" })),
      env.service.createRequest(request({ email: "second@example.com", acts: ["piano"] })),
    ]);
    expect([a.kind, b.kind].sort()).toEqual(["created", "slot_taken"]);
    expect(await env.count("status = 'pending'")).toBe(1);
    expect(env.calendar.events.size).toBe(1);
    expect(env.mailbox).toHaveLength(2); // only the successful request sends emails
  });

  it("edge case 12 at the database: the overlap constraint refuses the second insert", async () => {
    const start = local(DATE, "20:00");
    const row = (code: string, email: string) => ({
      code,
      startsAt: start,
      endsAt: start.plus({ hours: 2 }),
      blockRange: { start: start.minus({ minutes: 30 }), end: start.plus({ hours: 2, minutes: 15 }) },
      expiresAt: DateTime.utc().plus({ hours: 72 }),
      clientName: "X",
      email,
      phone: "070123456",
      eventType: "Party",
      venueName: "Club",
      venueAddress: "Street 1",
      guests: null,
      notes: null,
      locale: "mk" as const,
      actIds: ["piano"],
    });
    expect((await env.store.insertRequest(row("AAAAAAAAAA", "a@example.com"))).result).toBe("created");
    expect((await env.store.insertRequest(row("BBBBBBBBBB", "b@example.com"))).result).toBe("slot_taken");
    // Same email, start and end within 2 minutes: the first booking comes back.
    const again = await env.store.insertRequest(row("CCCCCCCCCC", "A@Example.com"));
    expect(again).toMatchObject({ result: "duplicate", code: "AAAAAAAAAA" });
    // A code that already exists: the caller retries with another.
    const sameCode = row("AAAAAAAAAA", "c@example.com");
    sameCode.startsAt = start.plus({ days: 1 });
    sameCode.endsAt = sameCode.startsAt.plus({ hours: 1 });
    sameCode.blockRange = { start: sameCode.startsAt, end: sameCode.endsAt };
    expect((await env.store.insertRequest(sameCode)).result).toBe("code_taken");
    expect(await env.count()).toBe(1);
  });

  it("edge case 8: a repeated identical request returns the first booking's code", async () => {
    const first = await env.service.createRequest(request());
    const second = await env.service.createRequest(request({ email: "ANA@example.com" }));
    expect(first.kind).toBe("created");
    expect(second.kind).toBe("duplicate");
    if (first.kind === "slot_taken" || second.kind === "slot_taken") return;
    expect(second.code).toBe(first.code);
    expect(second.statusUrl).toBe(`/en/booking/${first.code}`);
    expect(await env.count()).toBe(1);
    expect(env.calendar.events.size).toBe(1);
    expect(env.mailbox).toHaveLength(2); // no second round of emails
  });

  it("edge case 8: sent twice at the same moment, both answers carry the same code", async () => {
    const [a, b] = await Promise.all([env.service.createRequest(request()), env.service.createRequest(request())]);
    expect([a.kind, b.kind].sort()).toEqual(["created", "duplicate"]);
    expect(a.kind !== "slot_taken" && b.kind !== "slot_taken" && a.code === b.code).toBe(true);
    expect(await env.count()).toBe(1);
  });

  it("edge case 8: the same request more than 2 minutes later is refused", async () => {
    const first = await env.service.createRequest(request());
    expect(first.kind).toBe("created");
    await env.db.query("update bookings set created_at = now() - interval '3 minutes'");
    expect((await env.service.createRequest(request())).kind).toBe("slot_taken");
  });

  it("edge case 1: a lapsed hold is expired at booking time and the slot can be booked again", async () => {
    const first = await env.service.createRequest(request({ email: "first@example.com" }));
    if (first.kind !== "created") throw new Error("first booking failed");
    // The hold lapsed and the scheduled job has not run.
    await env.db.query("update bookings set expires_at = now() - interval '1 minute' where code = $1", [first.code]);
    env.mailbox.length = 0;

    const second = await env.service.createRequest(request({ email: "second@example.com" }));
    expect(second.kind).toBe("created");

    const old = (await env.booking(first.code))!;
    expect(old.status).toBe("expired");
    // Its calendar event is deleted and its client told; nothing is flagged.
    expect(env.calendar.deleted).toEqual(["evt1"]);
    expect(old.google_event_id).toBeNull();
    expect(old.calendar_sync_failed).toBe(false);
    const expiredMail = env.mailbox.find((m) => m.to === "first@example.com")!;
    expect(expiredMail.subject).toMatch(/^Your request has lapsed/);
    expect(expiredMail.text).toContain(`${APP_URL}/en/book`);
    expect(env.mailbox.filter((m) => m.to === "second@example.com")).toHaveLength(1);
  });

  it("edge case 2: a request 50 hours before the gig expires 24 hours before it", async () => {
    // Open around the clock, so a start about 50 hours from now is always offered.
    await env.db.query("update bookable_hours set opens_at = '00:00', closes_at = '00:00'");
    let start = DateTime.utc().plus({ hours: 50 }).setZone(ZONE);
    start = start.plus({ minutes: 30 - (start.minute % 30) }).startOf("minute");
    if (start.hour >= 23) start = start.plus({ hours: 2 });

    const result = await env.service.createRequest(request({ start: iso(start), hours: 1, acts: ["piano"] }));
    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    const row = (await env.booking(result.code))!;
    expect(ts(row.expires_at).equals(start.toUTC().minus({ hours: 24 }))).toBe(true);
  });

  it("edge case 9: an event added seconds before submit blocks the booking (no cache)", async () => {
    const input = { date: DATE, hours: 4, acts: ["piano"] };
    const before = await env.availability.dateSlots(input);
    expect(before.slots.map((s) => s.start)).toContain(iso(local(DATE, "20:00")));

    env.calendar.handMade = [{ start: local(DATE, "23:00"), end: local(DATE, "23:30") }];
    // The public endpoint may still show the time for up to 60 seconds ...
    const cached = await env.availability.dateSlots(input);
    expect(cached.slots.map((s) => s.start)).toContain(iso(local(DATE, "20:00")));
    // ... but booking creation reads the calendar fresh.
    expect((await env.service.createRequest(request())).kind).toBe("slot_taken");
    expect(await env.count()).toBe(0);
    expect(env.mailbox).toHaveLength(0);
  });

  it("piano only: the act removed by migration 0011 is refused, and nothing is stored or sent", async () => {
    await expect(env.service.createRequest(request({ acts: ["dj"] }))).rejects.toBeInstanceOf(AvailabilityInputError);
    await expect(env.service.createRequest(request({ acts: ["piano", "dj"] }))).rejects.toBeInstanceOf(AvailabilityInputError);
    expect(await env.count()).toBe(0);
    expect(env.mailbox).toHaveLength(0);
    expect(env.calendar.events.size).toBe(0);
  });

  it("a gig that starts after midnight belongs to the evening before", async () => {
    const next = DateTime.fromISO(DATE).plus({ days: 1 }).toISODate()!;
    const result = await env.service.createRequest(request({ start: iso(local(next, "00:30")), hours: 1, acts: ["piano"] }));
    expect(result.kind).toBe("created");
  });

  it("refuses a start time that is not offered", async () => {
    expect((await env.service.createRequest(request({ start: iso(local(DATE, "20:15")) }))).kind).toBe("slot_taken");
    expect((await env.service.createRequest(request({ start: iso(local(DATE, "23:00")) }))).kind).toBe("slot_taken"); // would end after 02:00
    const past = DateTime.now().setZone(ZONE).minus({ days: 2 }).toISODate()!;
    expect((await env.service.createRequest(request({ start: iso(local(past, "20:00")) }))).kind).toBe("slot_taken");
    expect(await env.count()).toBe(0);
  });

  it("refuses acts and lengths the settings do not allow", async () => {
    await expect(env.service.createRequest(request({ acts: ["sax"] }))).rejects.toBeInstanceOf(AvailabilityInputError);
    await expect(env.service.createRequest(request({ hours: 9 }))).rejects.toBeInstanceOf(AvailabilityInputError);
    await expect(env.service.createRequest(request({ hours: 2.25 }))).rejects.toBeInstanceOf(AvailabilityInputError);
  });

  it("keeps the booking when the calendar write fails, and flags it for a retry", async () => {
    env.calendar.failWrites = new CalendarError("No permission", "permission", GIGS_CALENDAR);
    const result = await env.service.createRequest(request());
    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    const row = (await env.booking(result.code))!;
    expect(row.calendar_sync_failed).toBe(true);
    expect(row.google_event_id).toBeNull();
    expect(env.mailbox).toHaveLength(2);
    expect(env.logs).toEqual([`booking ${result.code}: calendar event not created (permission)`]);
  });

  it("keeps the booking when emails fail, and logs no personal data", async () => {
    env.failEmails(true);
    const result = await env.service.createRequest(request());
    expect(result.kind).toBe("created");
    expect(env.logs).toHaveLength(2);
    expect(env.logs.join("\n")).toMatch(/email \(artist: new request\): not sent/);
    expect(env.logs.join("\n")).not.toMatch(/ana@example\.com|Ana Petrovska|\+389|artist@example/);
  });

  it("booking inserts take turns (advisory lock), so a race ends in 23P01, never a deadlock", async () => {
    const { rows } = await env.db.query<{ src: string }>("select prosrc as src from pg_proc where proname = 'create_booking_request'");
    expect(rows).toHaveLength(1);
    expect(rows[0].src).toMatch(/pg_advisory_xact_lock\(727431002\)/);
  });

  it.skipIf(testDbKind !== "url")("edge case 12 on two real connections: one created, one slot_taken, no deadlock", async () => {
    const second = await openSecondConnection(t);
    try {
      const start = local(DATE, "20:00");
      const row = (code: string, email: string) => ({
        code, startsAt: start, endsAt: start.plus({ hours: 1 }),
        blockRange: { start: start.minus({ minutes: 30 }), end: start.plus({ hours: 1, minutes: 15 }) },
        expiresAt: DateTime.utc().plus({ hours: 72 }), clientName: "X", email, phone: "070123456", eventType: "Party",
        venueName: "Club", venueAddress: "Street 1", guests: null, notes: null, locale: "mk" as const, actIds: ["piano"],
      });
      for (let i = 0; i < 5; i++) {
        await env.db.query("delete from bookings"); // throwaway test schema only
        const results = await Promise.all([
          sqlBookingStore(env.db).insertRequest(row(`RACE${i}AAAAA`, "a@example.com")),
          sqlBookingStore(second.db).insertRequest(row(`RACE${i}BBBBB`, "b@example.com")),
        ]);
        expect(results.map((r) => r.result).sort()).toEqual(["created", "slot_taken"]);
      }
    } finally {
      await second.close();
    }
  });

  it("only the server role may run create_booking_request", async () => {
    const { rows } = await env.db.query<{ ok: boolean }>(
      `select has_function_privilege('public',
         'create_booking_request(text, timestamptz, timestamptz, tstzrange, timestamptz, text, text, text, text, text, text, integer, text, text, text[])',
         'execute') as ok`,
    );
    expect(rows[0].ok).toBe(false);
  });
});
