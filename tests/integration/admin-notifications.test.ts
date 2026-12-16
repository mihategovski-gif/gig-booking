// Every ADMIN_EMAIL address receives the artist's notifications (owner's
// decision of 2026-12-06, plan section 8.2): new request, new enquiry, new
// review, client cancelled or moved a gig, calendar access lost. One email per
// address, each with its own idempotency key, and an address the provider
// refuses does not stop the others.
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BookingRequest } from "@/lib/booking-request";
import { CalendarError } from "@/lib/calendar";
import { generateReviewToken, hashReviewToken } from "@/lib/reviews";
import { BLOCKING_CALENDAR, bookingEnv } from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";
const DATE = DateTime.now().setZone(ZONE).plus({ days: 30 }).toISODate()!;
const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;

const ARTIST = "artist@example.test";
const MANAGER = "manager@example.test";
const ADMINS = [ARTIST, MANAGER];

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

describe.skipIf(!available)("artist notifications go to every admin (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t, { adminEmails: ADMINS });
  });
  afterEach(async () => {
    await t.close();
  });

  /** The emails sent to the admins, one list per address, in ADMINS order. */
  const toAdmins = () => ADMINS.map((a) => env.mailbox.filter((m) => m.to === a));

  /** Each admin got exactly one email with this subject; same content, different idempotency keys. */
  function expectOneEach(subject: RegExp) {
    const [artist, manager] = toAdmins();
    expect(artist).toHaveLength(1);
    expect(manager).toHaveLength(1);
    expect(artist[0].subject).toMatch(subject);
    expect(manager[0].subject).toBe(artist[0].subject);
    expect(manager[0].text).toBe(artist[0].text);
    expect(artist[0].idempotencyKey).toBeTruthy();
    expect(manager[0].idempotencyKey).toBeTruthy();
    expect(manager[0].idempotencyKey).not.toBe(artist[0].idempotencyKey);
    // The key never carries an address.
    for (const m of [...artist, ...manager]) expect(m.idempotencyKey).not.toMatch(/@/);
  }

  async function newRequest() {
    const r = await env.service.createRequest(request());
    if (r.kind !== "created") throw new Error(`booking not created: ${r.kind}`);
    return r.code;
  }

  it("new request: each admin gets the email, the client gets one", async () => {
    await newRequest();
    expectOneEach(/^Ново барање: /);
    expect(env.mailbox.filter((m) => m.to === "ana@example.com")).toHaveLength(1);
    expect(env.mailbox).toHaveLength(3);
  });

  it("an address the provider refuses does not stop the other admin or the client", async () => {
    env.refuseEmailsTo(ARTIST);
    await newRequest();
    const [artist, manager] = toAdmins();
    expect(artist).toHaveLength(0);
    expect(manager).toHaveLength(1);
    expect(env.mailbox.filter((m) => m.to === "ana@example.com")).toHaveLength(1);
    // The failure is logged once, without the address.
    expect(env.logs.filter((l) => l.startsWith("email (artist: new request)"))).toHaveLength(1);
    for (const l of env.logs) expect(l).not.toContain("@");
  });

  it("new enquiry: each admin gets the email", async () => {
    const r = await env.enquiries.create({
      desiredDate: DATE,
      preferredStart: "20:00",
      hours: 2,
      acts: ["piano"],
      clientName: "Elena",
      email: "elena@example.com",
      phone: null,
      message: "Is the 14th possible?",
      locale: "en",
      consent: true,
      website: "",
    } as Parameters<typeof env.enquiries.create>[0]);
    if (!r.ok) throw new Error(`enquiry refused: ${JSON.stringify(r.fieldErrors)}`);
    expectOneEach(/^Ново прашање/);
  });

  it("new review: each admin gets the email", async () => {
    const token = generateReviewToken();
    const end = DateTime.utc().minus({ hours: 48 }).startOf("minute");
    const start = end.minus({ hours: 2 });
    const { rows } = await env.db.query<{ id: string }>(
      `insert into bookings (code, status, source, starts_at, ends_at, block_range, expires_at, client_name, email, phone,
                             event_type, venue_name, venue_address, locale, review_token_hash, review_requested_at)
       values ('PAST000001', 'accepted', 'web', $1, $2, tstzrange($1::timestamptz, $2::timestamptz), $1, 'Ana', 'ana@example.com',
               '+389 70 123 456', 'Wedding', 'Lake Hotel', 'Quay 1, Ohrid', 'en', $3, now())
       returning id::text as id`,
      [start.toISO(), end.toISO(), hashReviewToken(token)],
    );
    await env.db.query("insert into booking_acts (booking_id, act_id) values ($1, 'piano')", [rows[0].id]);
    expect((await env.reviews.submit(token, { rating: 5, body: "Lovely evening.", displayName: "Ana P." })).result).toBe("created");
    expectOneEach(/^Нова рецензија: /);
  });

  it("client withdrew a request online: each admin gets the email", async () => {
    const code = await newRequest();
    env.mailbox.length = 0;
    await env.clientChanges.sendLink(code);
    const token = env.mailbox.at(-1)!.text.match(/\/manage\?token=([A-Za-z0-9_-]{43})/)![1];
    env.mailbox.length = 0;
    const result = await env.clientChanges.cancel(code, token, null);
    expect(result.ok).toBe(true);
    expectOneEach(/^Повлечено барање: /);
  });

  it("calendar access lost: each admin gets the alert, still once", async () => {
    env.calendar.failReads = new CalendarError("Free/busy failed: notFound", "not_found", BLOCKING_CALENDAR);
    for (let i = 0; i < 3; i++) {
      await env.availability.dateSlots({ date: DATE, hours: 2, acts: ["piano"] }, { fresh: true }).catch(() => {});
    }
    expectOneEach(/^Сајтот не може да го прочита вашиот календар$/);
  });
});
