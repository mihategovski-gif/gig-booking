// Blocked dates and manual gigs without a database: the local-time conversion
// of a block (plan section 20, edge case 16, and "a blocked whole day converts
// correctly on clock-change dates" from section 16), the block service's
// checks, the API input checks of sections 8.2, 19 and 20, and the manual gig
// confirmation email.
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { blockJson, handleCreateManualGig, handleDeleteBlock, handleSaveBlock, manualGigSchema } from "@/lib/admin-api";
import type { AdminBooking } from "@/lib/admin-bookings";
import { blockRange, blockToForm, createBlockService, type Block, type BlockStore } from "@/lib/blocks";
import { manualGigConfirmationEmail } from "@/lib/email-templates";

const ZONE = "Europe/Skopje";
const utc = (s: string) => DateTime.fromISO(s, { zone: "utc" });
const hours = (r: { start: DateTime; end: DateTime }) => r.end.diff(r.start, "hours").hours;

function range(input: Parameters<typeof blockRange>[0]) {
  const r = blockRange(input, ZONE);
  if (!r.ok) throw new Error(JSON.stringify(r.fieldErrors));
  return r.range;
}

describe("block times (section 20)", () => {
  it("whole days run from local midnight of the first day to local midnight after the last", () => {
    const r = range({ fromDate: "2027-06-12", toDate: "2027-06-14", wholeDays: true });
    expect(r.start.toISO()).toBe("2027-06-11T22:00:00.000Z"); // Skopje is UTC+2 in summer
    expect(r.end.toISO()).toBe("2027-06-14T22:00:00.000Z");
    expect(hours(r)).toBe(72);
  });

  it("section 16: a blocked whole day converts correctly on clock-change dates", () => {
    // 28 March 2027: clocks go from 02:00 to 03:00, so the day has 23 hours.
    const spring = range({ fromDate: "2027-03-28", toDate: "2027-03-28", wholeDays: true });
    expect(spring.start.toISO()).toBe("2027-03-27T23:00:00.000Z"); // 00:00 CET
    expect(spring.end.toISO()).toBe("2027-03-28T22:00:00.000Z"); // 00:00 CEST
    expect(hours(spring)).toBe(23);
    // 31 October 2027: clocks go from 03:00 back to 02:00, so the day has 25 hours.
    const autumn = range({ fromDate: "2027-10-31", toDate: "2027-10-31", wholeDays: true });
    expect(autumn.start.toISO()).toBe("2027-10-30T22:00:00.000Z"); // 00:00 CEST
    expect(autumn.end.toISO()).toBe("2027-10-31T23:00:00.000Z"); // 00:00 CET
    expect(hours(autumn)).toBe(25);
    // Across the change: two local days, 47 hours.
    expect(hours(range({ fromDate: "2027-03-27", toDate: "2027-03-28", wholeDays: true }))).toBe(47);
  });

  it("with times: start time on the first day to end time on the last; a skipped time is refused, a repeated one is its first occurrence", () => {
    const r = range({ fromDate: "2027-06-12", toDate: "2027-06-13", wholeDays: false, startTime: "18:00", endTime: "09:30" });
    expect(r.start.toISO()).toBe("2027-06-12T16:00:00.000Z");
    expect(r.end.toISO()).toBe("2027-06-13T07:30:00.000Z");

    const skipped = blockRange({ fromDate: "2027-03-28", toDate: "2027-03-28", wholeDays: false, startTime: "02:30", endTime: "05:00" }, ZONE);
    expect(skipped.ok).toBe(false);
    expect(!skipped.ok && Object.keys(skipped.fieldErrors)).toEqual(["startTime"]);

    const repeated = range({ fromDate: "2027-10-31", toDate: "2027-10-31", wholeDays: false, startTime: "01:00", endTime: "02:30" });
    expect(repeated.end.toISO()).toBe("2027-10-31T00:30:00.000Z"); // first 02:30, still summer time
  });

  it("refuses a last day before the first, an end before the start, and bad dates or times", () => {
    const fields = (input: Parameters<typeof blockRange>[0]) => {
      const r = blockRange(input, ZONE);
      return r.ok ? [] : Object.keys(r.fieldErrors);
    };
    expect(fields({ fromDate: "2027-06-12", toDate: "2027-06-11", wholeDays: true })).toEqual(["toDate"]);
    expect(fields({ fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: false, startTime: "14:00", endTime: "14:00" })).toEqual(["endTime"]);
    expect(fields({ fromDate: "2027-02-30", toDate: "2027-06-12", wholeDays: true })).toEqual(["fromDate"]);
    expect(fields({ fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: false, startTime: "25:00", endTime: null })).toEqual(["startTime", "endTime"]);
  });

  it("a stored block shows again as whole days only when both ends are local midnight", () => {
    const whole = range({ fromDate: "2027-03-28", toDate: "2027-03-29", wholeDays: true });
    expect(blockToForm(whole, ZONE)).toEqual({ fromDate: "2027-03-28", toDate: "2027-03-29", wholeDays: true, startTime: null, endTime: null });
    const timed = range({ fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: false, startTime: "00:00", endTime: "14:00" });
    expect(blockToForm(timed, ZONE)).toEqual({ fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: false, startTime: "00:00", endTime: "14:00" });
  });
});

describe("block service checks", () => {
  function fakeStore(): BlockStore & { saved: Block[] } {
    const saved: Block[] = [];
    return {
      saved,
      listCurrent: async () => saved,
      get: async (id) => saved.find((b) => b.id === id) ?? null,
      insert: async (r, note) => {
        const b = { id: `b${saved.length + 1}`, start: r.start, end: r.end, note, createdAt: DateTime.utc() };
        saved.push(b);
        return b;
      },
      update: async () => null,
      delete: async () => false,
      activeBookingsOverlapping: async () => [],
    };
  }

  it("refuses a block that has already ended, trims the note, and changes nothing on a refusal", async () => {
    const store = fakeStore();
    let changes = 0;
    const service = createBlockService({
      store,
      loadZone: async () => ZONE,
      afterChange: () => changes++,
      now: () => utc("2027-06-12T10:00:00Z"),
    });
    expect(await service.create({ fromDate: "2027-06-11", toDate: "2027-06-11", wholeDays: true })).toMatchObject({ status: 400 });
    expect(await service.create({ fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: false, startTime: "08:00", endTime: "12:00" })).toMatchObject({
      status: 400,
    }); // ended at 10:00 UTC = 12:00 local
    expect(store.saved).toEqual([]);
    expect(changes).toBe(0);

    // Still running today: allowed.
    const ok = await service.create({ fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: true, note: "  Family day  " });
    expect(ok.ok && ok.block.note).toBe("Family day");
    expect(changes).toBe(1);
    expect(await service.update("missing", { fromDate: "2027-06-13", toDate: "2027-06-13", wholeDays: true })).toEqual({
      ok: false,
      status: 404,
      error: "not_found",
    });
    expect(changes).toBe(1);
  });
});

describe("admin API input (sections 8.2, 19, 20)", () => {
  const validGig = {
    acts: ["piano"],
    start: "2027-06-12T18:00:00Z",
    hours: 3,
    clientName: "Marko",
    eventType: "Birthday",
    venueName: "Bar",
    locale: "mk",
  };

  it("Add gig: email, phone and address are optional; empty strings count as not given", () => {
    const parsed = manualGigSchema.parse({ ...validGig, email: "", phone: " ", venueAddress: "", notes: "", guests: null });
    expect(parsed).toMatchObject({ email: null, phone: null, venueAddress: null, notes: null, guests: null });
    expect(manualGigSchema.parse(validGig)).toMatchObject({ email: null, phone: null, venueAddress: null });
  });

  it("Add gig: 400 with field errors, before the service is asked", async () => {
    const service = { createManualGig: async () => ({ ok: false, status: 404, error: "not_found" }) as never };
    for (const [body, field] of [
      [{ ...validGig, acts: [] }, "acts"],
      [{ ...validGig, acts: ["piano", "piano"] }, "acts"],
      [{ ...validGig, email: "not-an-email" }, "email"],
      [{ ...validGig, phone: "123" }, "phone"],
      [{ ...validGig, clientName: "" }, "clientName"],
      [{ ...validGig, venueName: undefined }, "venueName"],
      [{ ...validGig, hours: 30 }, "hours"],
      [{ ...validGig, start: "tomorrow" }, "start"],
      [{ ...validGig, locale: "de" }, "locale"],
      [{ ...validGig, force: "yes" }, "force"],
    ] as const) {
      const r = await handleCreateManualGig(body, service);
      expect(r.status, field).toBe(400);
      expect(Object.keys((r.body as { fieldErrors: object }).fieldErrors), field).toContain(field);
    }
    expect((await handleCreateManualGig(null, service)).status).toBe(400);
  });

  it("Add gig: 201 with the booking; errors keep their status and fields", async () => {
    const booking = {
      id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
      code: "K7M2Q9XWTA",
      status: "accepted",
      source: "manual",
      start: utc("2027-06-12T18:00:00Z"),
      end: utc("2027-06-12T21:00:00Z"),
      expiresAt: utc("2026-11-23T10:00:00Z"),
      createdAt: utc("2026-11-23T10:00:00Z"),
      decidedAt: utc("2026-11-23T10:00:00Z"),
      actIds: ["piano"],
      eventType: "Birthday",
      venueName: "Bar",
      venueAddress: null,
      clientName: "Marko",
      email: null,
      phone: null,
      guests: null,
      notes: null,
      locale: "mk",
      artistMessage: null,
      googleEventId: "evt1",
      calendarSyncFailed: false,
      calendarMismatch: null,
      cancelledBy: null,
      cancelReason: null,
      changes: [],
      blockRange: { start: utc("2027-06-12T16:30:00Z"), end: utc("2027-06-12T22:00:00Z") },
    } as AdminBooking;
    const created = await handleCreateManualGig(validGig, { createManualGig: async () => ({ ok: true, booking }) });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ booking: { code: "K7M2Q9XWTA", source: "manual", status: "accepted", onCalendar: true } });

    const clash = await handleCreateManualGig(validGig, {
      createManualGig: async () => ({ ok: false, status: 409, error: "slot_taken", clashCode: "ABCDEFGHJK" }),
    });
    expect(clash).toEqual({ status: 409, body: { error: "slot_taken", clashCode: "ABCDEFGHJK" } });
    const conflict = await handleCreateManualGig(validGig, {
      createManualGig: async () => ({ ok: false, status: 409, error: "calendar_conflict", conflicts: [{ start: "a", end: "b" }] }),
    });
    expect(conflict).toEqual({ status: 409, body: { error: "calendar_conflict", conflicts: [{ start: "a", end: "b" }] } });
  });

  it("blocks: times are needed unless whole days; 404 for an id that is not a UUID; the note is at most 200 characters", async () => {
    const calls: string[] = [];
    const service = {
      create: async () => {
        calls.push("create");
        return { ok: false, status: 404, error: "not_found" } as never;
      },
      update: async () => {
        calls.push("update");
        return { ok: false, status: 404, error: "not_found" } as never;
      },
      remove: async () => {
        calls.push("remove");
        return { ok: false, status: 404, error: "not_found" } as const;
      },
    };
    const noTimes = await handleSaveBlock(null, { fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: false }, service);
    expect(noTimes.status).toBe(400);
    expect(Object.keys((noTimes.body as { fieldErrors: object }).fieldErrors).sort()).toEqual(["endTime", "startTime"]);
    expect((await handleSaveBlock(null, { fromDate: "12.06.2027", toDate: "2027-06-12", wholeDays: true }, service)).status).toBe(400);
    expect((await handleSaveBlock(null, { fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: true, note: "x".repeat(201) }, service)).status).toBe(400);
    expect(await handleSaveBlock("nope", { fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: true }, service)).toEqual({
      status: 404,
      body: { error: "not_found" },
    });
    expect(await handleDeleteBlock("nope", service)).toEqual({ status: 404, body: { error: "not_found" } });
    expect(calls).toEqual([]);
  });

  it("blocks: the JSON carries the form view and the bookings inside, never more than admin needs", () => {
    const r = range({ fromDate: "2027-06-12", toDate: "2027-06-12", wholeDays: true });
    const json = blockJson({
      block: { id: "b1", start: r.start, end: r.end, note: "Private", createdAt: utc("2026-11-23T10:00:00Z") },
      form: blockToForm(r, ZONE),
      overlapping: [
        {
          id: "x",
          code: "K7M2Q9XWTA",
          status: "accepted",
          source: "web",
          start: utc("2027-06-12T18:00:00Z"),
          end: utc("2027-06-12T20:00:00Z"),
          clientName: "Ana",
          eventType: "Wedding",
          actIds: ["piano"],
        },
      ],
    });
    expect(json).toEqual({
      id: "b1",
      start: "2027-06-11T22:00:00Z",
      end: "2027-06-12T22:00:00Z",
      note: "Private",
      fromDate: "2027-06-12",
      toDate: "2027-06-12",
      wholeDays: true,
      startTime: null,
      endTime: null,
      overlapping: [
        { code: "K7M2Q9XWTA", status: "accepted", source: "web", start: "2027-06-12T18:00:00Z", end: "2027-06-12T20:00:00Z", clientName: "Ana", eventType: "Wedding", acts: ["piano"] },
      ],
    });
  });
});

describe("manual gig confirmation email (section 10)", () => {
  const b = {
    code: "K7M2Q9XWTA",
    locale: "mk" as const,
    actIds: ["piano"],
    start: utc("2027-06-12T18:00:00Z"),
    end: utc("2027-06-12T22:00:00Z"),
    eventType: "Роденден <b>",
    venueName: "Бар",
    venueAddress: null,
    clientName: "Марко",
    email: "marko@example.com",
    phone: null,
    guests: null,
    notes: null,
    expiresAt: utc("2026-11-23T10:00:00Z"),
  };
  const ctx = {
    appUrl: "https://booking.example.test",
    zone: ZONE,
    acts: [
      { id: "piano", nameMk: "Пијано", nameEn: "Piano" },
    ],
  };

  it("in the client's language, with the booking code, the gig and the status page; client text is escaped", () => {
    const mk = manualGigConfirmationEmail(b, ctx);
    expect(mk.subject).toBe("Вашата резервација е потврдена · сабота, 12 јуни 2027");
    expect(mk.text).toContain("Здраво Марко,");
    expect(mk.text).toContain("Код на резервацијата: K7M2Q9XWTA");
    expect(mk.text).toContain("Настап: Пијано");
    expect(mk.text).toContain("20:00 – 00:00");
    expect(mk.text).toContain("https://booking.example.test/mk/booking/K7M2Q9XWTA");
    expect(mk.html).toContain("Роденден &lt;b&gt;");
    expect(mk.html).not.toContain("Роденден <b>");

    const en = manualGigConfirmationEmail({ ...b, locale: "en" }, ctx);
    expect(en.subject).toBe("Your booking is confirmed · Saturday, 12 June 2027");
    expect(en.text).toContain("Booking code: K7M2Q9XWTA");
    expect(en.text).toContain("Act: Piano");
    expect(en.text).toContain("https://booking.example.test/en/booking/K7M2Q9XWTA");
  });
});
