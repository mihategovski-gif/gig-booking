// Enquiries (plan section 23) against a real PostgreSQL test database (PGlite,
// or TEST_DATABASE_URL; never DATABASE_URL), with a fake Google Calendar and a
// fake mailbox.
//
// Milestone 10 "done when" (an enquiry for a full date reaches admin, emails
// both sides, holds no slot, and can be turned into a manual gig), edge case
// 17 of section 13, and the hourly job's task 6 (section 12): closed enquiries
// older than the retention period are deleted, and a second run deletes
// nothing more. The enquiry rate limit is a unit test (tests/unit/enquiries.test.ts).
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ManualGigInput } from "@/lib/admin-bookings";
import type { BookingRequest } from "@/lib/booking-request";
import type { JobReport, TaskResult } from "@/lib/cron";
import type { EnquiryRequest } from "@/lib/enquiry-request";
import { ADMIN_EMAIL, bookingEnv } from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";

const DATE = DateTime.now().setZone(ZONE).plus({ days: 30 }).toISODate()!;
const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;

function enquiry(overrides: Partial<EnquiryRequest> = {}): EnquiryRequest {
  return {
    desiredDate: DATE,
    acts: ["piano"],
    hours: 2,
    preferredStart: "20:00",
    clientName: "Elena Stojanova",
    email: "elena@example.com",
    phone: "+389 70 555 111",
    message: "Is there really nothing free that evening?",
    locale: "en",
    consent: true,
    website: "",
    ...overrides,
  };
}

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
    clientName: "Elena Stojanova",
    email: "elena@example.com",
    phone: "+389 70 555 111",
    eventType: "Birthday",
    venueName: "Old Town Bar",
    venueAddress: null,
    guests: null,
    notes: null,
    locale: "en",
    ...overrides,
  };
}

function ok<T>(r: TaskResult<T>): T {
  if (!r.ok) throw new Error(`task failed: ${r.error}`);
  return r as T;
}

describe.skipIf(!available)("enquiries (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t);
  });
  afterEach(async () => {
    await t.close();
  });

  const slots = async (date = DATE) => (await env.availability.dateSlots({ date, hours: 2, acts: ["piano"] }, { fresh: true })).slots;
  const month = async () => (await env.availability.monthAvailability({ month: DATE.slice(0, 7), hours: 2, acts: ["piano"] }, { fresh: true })).dates;
  const enquiryRows = async () => (await t.db.query<Record<string, unknown>>("select * from enquiries")).rows;

  async function send(overrides: Partial<EnquiryRequest> = {}) {
    const r = await env.enquiries.create(enquiry(overrides));
    if (!r.ok) throw new Error(`enquiry refused: ${JSON.stringify(r.fieldErrors)}`);
    return r.enquiry;
  }

  /** Blocks the whole of DATE, so it shows no free slot. */
  async function fillDate() {
    const block = await env.blocks.create({ fromDate: DATE, toDate: DATE, wholeDays: true, note: "Holiday" });
    if (!block.ok) throw new Error("block not saved");
    expect(await slots()).toEqual([]);
    expect((await month())[DATE]).toBe(false);
  }

  describe("edge case 17: an enquiry is not a booking", () => {
    it("holds no slot, creates no booking and no calendar event; availability for the date is unchanged", async () => {
      const slotsBefore = await slots();
      const monthBefore = await month();
      expect(slotsBefore.length).toBeGreaterThan(0);

      const e = await send();
      expect(e.status).toBe("new");
      expect(e.desiredDate).toBe(DATE);

      expect(await slots()).toEqual(slotsBefore);
      expect(await month()).toEqual(monthBefore);
      expect(await env.count()).toBe(0);
      expect(env.calendar.writeCalls).toBe(0);
      expect(env.calendar.events.size).toBe(0);

      // The time it asked about can still be booked by anyone.
      const booking = await env.service.createRequest(webRequest());
      expect(booking.kind).toBe("created");
    });

    it("both emails say it is a question, not a booking; neither links to a status page", async () => {
      const e = await send();
      expect(env.mailbox.map((m) => m.to).sort()).toEqual([ADMIN_EMAIL, "elena@example.com"].sort());
      const client = env.mailbox.find((m) => m.to === "elena@example.com")!;
      const artist = env.mailbox.find((m) => m.to === ADMIN_EMAIL)!;
      expect(client.text).toContain("This is a question, not a booking: nothing is reserved and no time is held for you.");
      expect(artist.text).toContain("Ова е прашање, а не барање за резервација");
      expect(artist.text).toContain(`/admin/enquiries#enquiry-${e.id}`);
      for (const m of env.mailbox) expect(m.text).not.toContain("/booking/");
      expect(client.idempotencyKey).toBe(`enquiry-${e.id}-client`);
      // One key per admin address: the base key and a short hash of the address.
      expect(artist.idempotencyKey).toMatch(new RegExp(`^enquiry-${e.id}-artist-[0-9a-f]{12}$`));
    });
  });

  it("done when: an enquiry for a date with no free slot reaches admin, emails both sides, holds nothing, and becomes a manual gig", async () => {
    await fillDate();
    const writesBefore = env.calendar.writeCalls;

    // An older enquiry first, so the list order can be checked.
    await t.db.query(
      "insert into enquiries (desired_date, client_name, email, locale, created_at) values ($1, 'Earlier Client', 'earlier@example.com', 'mk', now() - interval '1 day')",
      [DATE],
    );
    const e = await send();

    // Reaches admin: newest first, status new.
    const list = await env.enquiries.list();
    expect(list.map((x) => x.clientName)).toEqual(["Elena Stojanova", "Earlier Client"]);
    expect(list[0]).toMatchObject({ status: "new", desiredDate: DATE, preferredStart: "20:00", hours: 2, actIds: ["piano"], bookingId: null });
    // Emails both sides.
    expect(env.mailbox.map((m) => m.to).sort()).toEqual([ADMIN_EMAIL, "elena@example.com"].sort());
    // Holds nothing: no booking, no calendar write.
    expect(await env.count()).toBe(0);
    expect(env.calendar.writeCalls).toBe(writesBefore);

    // Create gig: the blocked day gives the "Add anyway" warning first...
    const warned = await env.admin.createManualGig(gig({ enquiryId: e.id }));
    expect(warned).toMatchObject({ ok: false, status: 409, error: "calendar_conflict" });
    expect((await env.enquiryStore.get(e.id))!.status).toBe("new");
    // ...then Add anyway saves the gig and links the enquiry.
    const added = await env.admin.createManualGig(gig({ enquiryId: e.id, force: true }));
    if (!added.ok) throw new Error(`gig not added: ${added.error}`);
    expect(added.enquiryLinked).toBe(true);
    expect(added.booking).toMatchObject({ source: "manual", status: "accepted", clientName: "Elena Stojanova" });
    expect(env.calendar.events.size).toBe(1); // the gig's confirmed event, written by Add gig

    const linked = (await env.enquiryStore.get(e.id))!;
    expect(linked).toMatchObject({ status: "answered", bookingId: added.booking.id, bookingCode: added.booking.code });
    // The other enquiry is untouched.
    expect((await env.enquiries.list())[1]).toMatchObject({ status: "new", bookingId: null });
  });

  it("Create gig with an unknown enquiry adds nothing; a gig refused for a clash leaves the enquiry as it was", async () => {
    const missing = await env.admin.createManualGig(gig({ enquiryId: "00000000-0000-4000-8000-000000000000" }));
    expect(missing).toMatchObject({ ok: false, status: 400, fieldErrors: { enquiryId: ["Unknown enquiry"] } });
    expect(await env.count()).toBe(0);

    const e = await send();
    const first = await env.admin.createManualGig(gig({ clientName: "Someone else", email: null }));
    expect(first.ok).toBe(true);
    const clash = await env.admin.createManualGig(gig({ enquiryId: e.id }));
    expect(clash).toMatchObject({ ok: false, status: 409, error: "slot_taken" });
    expect(await env.enquiryStore.get(e.id)).toMatchObject({ status: "new", bookingId: null });

    // Without an enquiry the answer has no enquiryLinked at all.
    const plain = await env.admin.createManualGig(gig({ start: iso(local(DATE, "12:00")), email: null }));
    expect(plain.ok && "enquiryLinked" in plain).toBe(false);
  });

  it("refuses dates outside today to the booking horizon, acts that are not offered and lengths that are not offered", async () => {
    const today = DateTime.now().setZone(ZONE);
    const refused = async (overrides: Partial<EnquiryRequest>) => {
      const r = await env.enquiries.create(enquiry(overrides));
      expect(r.ok).toBe(false);
      return r.ok ? [] : Object.keys(r.fieldErrors);
    };
    expect(await refused({ desiredDate: today.minus({ days: 1 }).toISODate()! })).toEqual(["desiredDate"]);
    expect(await refused({ desiredDate: today.plus({ days: 541 }).toISODate()! })).toEqual(["desiredDate"]);
    expect(await refused({ acts: ["harp"] })).toEqual(["acts"]);
    expect(await refused({ hours: 8.5 })).toEqual(["hours"]);
    // The act removed in the piano-only scope change (migration 0011) is refused.
    expect(await refused({ acts: ["dj"] })).toEqual(["acts"]);
    // So is piano while it is switched off in settings.
    await t.db.query("update acts set is_active = false where id = 'piano'");
    expect(await refused({ acts: ["piano"] })).toEqual(["acts"]);
    await t.db.query("update acts set is_active = true where id = 'piano'");
    expect(await enquiryRows()).toEqual([]);
    expect(env.mailbox).toEqual([]);

    // Today and the last day of the horizon are fine; optional fields may be empty.
    await send({ desiredDate: today.toISODate()!, acts: [], hours: null, preferredStart: null, phone: null, message: null });
    await send({ desiredDate: today.plus({ days: 540 }).toISODate()! });
    expect(await enquiryRows()).toHaveLength(2);
  });

  it("is stored even when the emails cannot be sent", async () => {
    env.failEmails(true);
    const e = await send();
    expect(await env.enquiryStore.get(e.id)).toMatchObject({ status: "new" });
    expect(env.logs.filter((l) => l.includes("enquiry")).length).toBe(2);
    expect(env.logs.join("\n")).not.toContain("elena@example.com");
  });

  it("Mark answered and Close; an unknown enquiry is not found", async () => {
    const e = await send();
    expect(await env.enquiries.setStatus(e.id, "answered")).toMatchObject({ ok: true, enquiry: { status: "answered" } });
    expect(await env.enquiries.setStatus(e.id, "closed")).toMatchObject({ ok: true, enquiry: { status: "closed" } });
    expect(await env.enquiries.setStatus(e.id, "closed")).toMatchObject({ ok: true, enquiry: { status: "closed" } });
    expect(await env.enquiries.setStatus("00000000-0000-4000-8000-000000000000", "closed")).toEqual({ ok: false, status: 404, error: "not_found" });
  });

  describe("hourly job, task 6: delete old closed enquiries", () => {
    async function insertAged(name: string, status: "new" | "answered" | "closed", monthsAgo: number) {
      await t.db.query(
        `insert into enquiries (desired_date, client_name, email, locale, status, created_at)
         values ($1, $2, 'old@example.com', 'mk', $3::enquiry_status, now() - make_interval(months => $4))`,
        [DATE, name, status, monthsAgo],
      );
    }
    const names = async () => (await t.db.query<{ client_name: string }>("select client_name from enquiries order by client_name")).rows.map((r) => r.client_name);
    const run = async () => {
      const outcome = await env.job.run();
      if (outcome.status !== "done") throw new Error("job did not run");
      return outcome.report as JobReport;
    };

    it("deletes closed enquiries received over 12 months ago, keeps new, answered and recent ones, and deletes nothing more on a second run", async () => {
      await insertAged("closed 13", "closed", 13);
      await insertAged("closed 25", "closed", 25);
      await insertAged("answered 13", "answered", 13);
      await insertAged("new 13", "new", 13);
      await insertAged("closed 11", "closed", 11);

      const first = await run();
      expect(first.ok).toBe(true);
      expect(ok(first.enquiryRetention).deleted).toBe(2);
      expect(await names()).toEqual(["answered 13", "closed 11", "new 13"]);

      const second = await run();
      expect(ok(second.enquiryRetention).deleted).toBe(0);
      expect(await names()).toEqual(["answered 13", "closed 11", "new 13"]);

      // The period is a setting.
      await t.db.query("update settings set enquiry_retention_months = 10");
      expect(ok((await run()).enquiryRetention).deleted).toBe(1);
      expect(await names()).toEqual(["answered 13", "new 13"]);
    });

    it("a gig made from an enquiry is kept when the enquiry is deleted", async () => {
      const e = await send();
      const added = await env.admin.createManualGig(gig({ enquiryId: e.id }));
      if (!added.ok) throw new Error("gig not added");
      await env.enquiries.setStatus(e.id, "closed");
      await t.db.query("update enquiries set created_at = now() - interval '13 months' where id = $1", [e.id]);
      expect(ok((await run()).enquiryRetention).deleted).toBe(1);
      expect(await env.booking(added.booking.code)).toMatchObject({ status: "accepted", source: "manual" });
    });

    it("the enquiry retention setting is saved with the other settings", async () => {
      const { toSettingsForm, adminSettingsSchema } = await import("@/lib/admin-settings");
      const form = toSettingsForm(await env.settingsStore.load());
      expect(form.settings.enquiryRetentionMonths).toBe(12);
      form.settings.enquiryRetentionMonths = 24;
      await env.settingsStore.save(adminSettingsSchema.parse(form));
      const saved = (await env.data.loadConfig()).settings;
      expect(saved.enquiryRetentionMonths).toBe(24);
      expect(saved.retentionMonths).toBe(12);
    });
  });
});
