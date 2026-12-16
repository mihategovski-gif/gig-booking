import { DateTime } from "luxon";
import { beforeEach, describe, expect, it } from "vitest";
import type { Interval } from "@/lib/availability";
import { handleAvailabilityRequest } from "@/lib/availability-api";
import {
  createAvailabilityService,
  type AvailabilityConfig,
  type AvailabilityData,
  type StoredBooking,
} from "@/lib/availability-service";
import { CalendarError, type CalendarReader } from "@/lib/calendar";

const ZONE = "Europe/Skopje";
const utc = (iso: string) => DateTime.fromISO(iso, { zone: "utc" });
const local = (iso: string) => DateTime.fromISO(iso, { zone: ZONE }).toUTC();

function config(overrides: Partial<AvailabilityConfig["settings"]> = {}): AvailabilityConfig {
  return {
    settings: {
      timezone: ZONE,
      slotStepMin: 30,
      durationStepMin: 30,
      minHours: 1,
      maxHours: 8,
      minNoticeHours: 48,
      horizonDays: 540,
      pendingExpiryHours: 72,
      reviewLinkDays: 60,
      retentionMonths: 12,
      enquiryRetentionMonths: 12,
      galleryMaxUploadMb: 8,
      videoHosts: ["youtube", "vimeo"],
      blockingCalendarIds: ["artist@example.com"],
      gigsCalendarId: "gigs@group.calendar.google.com",
      socialLinks: {},
      serviceArea: "",
      clientChangeDays: 3,
      contactEmail: null,
      contactPhone: null,
      ...overrides,
    },
    bookableHours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      opensAt: "10:00:00",
      closesAt: "02:00:00",
      isClosed: false,
    })),
    acts: [
      { id: "piano", nameMk: "Пијано", nameEn: "Piano", descriptionMk: "", descriptionEn: "", setupMin: 30, teardownMin: 15, isActive: true, sortOrder: 1 },
    ],
  };
}

/** A fake Google Calendar whose events can change between reads. */
class FakeCalendar implements CalendarReader {
  blocking: Interval[] = [];
  gigs: Interval[] = [];
  reads = 0;
  failWith: CalendarError | null = null;
  lastRange: Interval | null = null;

  async blockingBusy(_ids: string[], range: Interval) {
    this.reads++;
    this.lastRange = range;
    if (this.failWith) throw this.failWith;
    return this.blocking.filter((b) => b.start < range.end && range.start < b.end);
  }
  async gigsHandMadeBusy(_id: string, range: Interval) {
    if (this.failWith) throw this.failWith;
    return this.gigs.filter((b) => b.start < range.end && range.start < b.end);
  }
}

class FakeData implements AvailabilityData {
  cfg = config();
  bookings: StoredBooking[] = [];
  blocks: Interval[] = [];
  async loadConfig() {
    return this.cfg;
  }
  async loadBookings() {
    return this.bookings;
  }
  async loadBlockedPeriods() {
    return this.blocks;
  }
}

let clock: DateTime;
let calendar: FakeCalendar;
let data: FakeData;
let service: ReturnType<typeof createAvailabilityService>;

beforeEach(() => {
  clock = utc("2027-06-01T10:00:00Z");
  calendar = new FakeCalendar();
  data = new FakeData();
  service = createAvailabilityService({ data, calendar, now: () => clock });
});

const DATE = "2027-06-12"; // a Saturday, UTC+2
const starts = (slots: { label: string }[]) => slots.map((s) => s.label.slice(0, 5));

describe("dateSlots", () => {
  it("returns every free start with UTC times and a local label", async () => {
    const { date, slots } = await service.dateSlots({ date: DATE, hours: 4, acts: ["piano"] });
    expect(date).toBe(DATE);
    // 10:00 to 22:00 local in 30-minute steps: the 4-hour gig must end by 02:00.
    expect(slots).toHaveLength(25);
    expect(slots[0]).toEqual({ start: "2027-06-12T08:00:00Z", end: "2027-06-12T12:00:00Z", label: "10:00 – 14:00" });
    expect(slots.at(-1)).toEqual({ start: "2027-06-12T20:00:00Z", end: "2027-06-13T00:00:00Z", label: "22:00 – 02:00" });
  });

  it("removes the slots an event on a blocking calendar overlaps, buffers included", async () => {
    calendar.blocking = [{ start: local("2027-06-12T15:00"), end: local("2027-06-12T16:00") }];
    const { slots } = await service.dateSlots({ date: DATE, hours: 2, acts: ["piano"] });
    // Piano: 30 min setup, 15 min teardown. A 2-hour gig starting at 12:30 is
    // packed down by 14:45; one starting at 16:30 sets up from 16:00.
    expect(starts(slots)).toContain("12:30");
    expect(starts(slots)).not.toContain("13:00");
    expect(starts(slots)).not.toContain("16:00");
    expect(starts(slots)).toContain("16:30");
  });

  it("a hand-made event on the Gigs calendar blocks its slots", async () => {
    calendar.gigs = [{ start: local("2027-06-12T20:00"), end: local("2027-06-12T23:00") }];
    const { slots } = await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] });
    expect(starts(slots)).not.toContain("20:00");
    expect(starts(slots)).not.toContain("22:30");
    expect(starts(slots)).toContain("18:30");
    expect(starts(slots)).toContain("23:30");
  });

  it("a 4-hour piano gig uses the buffers from settings (here 90 min setup, 60 min pack-down) around a busy hour", async () => {
    Object.assign(data.cfg.acts[0], { setupMin: 90, teardownMin: 60 });
    calendar.gigs = [{ start: local("2027-06-12T20:00"), end: local("2027-06-12T21:00") }];
    const { slots } = await service.dateSlots({ date: DATE, hours: 4, acts: ["piano"] });
    // Start S is blocked when [S - 90 min, S + 4 h + 60 min) touches 20:00-21:00,
    // that is from 15:30 to 22:00. 22:00 is also the last start that ends by 02:00.
    expect(starts(slots)).toEqual([
      "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00",
    ]);
  });

  it("pending and accepted bookings and blocked periods block; lapsed pending does not", async () => {
    const block = (from: string, to: string) => ({ start: local(from), end: local(to) });
    data.bookings = [
      { status: "accepted", expiresAt: clock, blockRange: block("2027-06-12T10:00", "2027-06-12T12:00") },
      { status: "pending", expiresAt: clock.plus({ hours: 1 }), blockRange: block("2027-06-12T14:00", "2027-06-12T16:00") },
      { status: "pending", expiresAt: clock.minus({ hours: 1 }), blockRange: block("2027-06-12T18:00", "2027-06-12T20:00") },
    ];
    data.blocks = [block("2027-06-12T22:00", "2027-06-13T00:00")];
    const { slots } = await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] });
    expect(starts(slots)).not.toContain("10:30");
    expect(starts(slots)).not.toContain("14:30");
    expect(starts(slots)).toContain("18:30"); // lapsed hold is free
    expect(starts(slots)).not.toContain("22:00");
  });

  it("reads the calendar wide enough for gigs that run past midnight", async () => {
    Object.assign(data.cfg.acts[0], { setupMin: 90, teardownMin: 60 });
    await service.dateSlots({ date: "2027-06-30", hours: 4, acts: ["piano"] });
    const range = calendar.lastRange!;
    expect(range.start <= local("2027-05-31T00:00").minus({ minutes: 90 })).toBe(true);
    expect(range.end >= local("2027-07-02T00:00").plus({ minutes: 60 })).toBe(true);
  });

  it("does not read the calendar for dates in the past or beyond the horizon", async () => {
    expect((await service.dateSlots({ date: "2027-05-01", hours: 4, acts: ["piano"] })).slots).toEqual([]);
    expect((await service.dateSlots({ date: "2029-12-01", hours: 4, acts: ["piano"] })).slots).toEqual([]);
    expect(calendar.reads).toBe(0);
  });
});

describe("calendar cache (60 seconds, per month)", () => {
  const evening = () => [{ start: local("2027-06-12T20:00"), end: local("2027-06-12T21:00") }];

  it("a new calendar event removes the matching slots within 60 seconds", async () => {
    const before = await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] });
    expect(starts(before.slots)).toContain("20:00");

    calendar.blocking = evening(); // the artist adds an event in Google

    clock = clock.plus({ seconds: 59 });
    const cached = await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] });
    expect(starts(cached.slots)).toContain("20:00");
    expect(calendar.reads).toBe(1);

    clock = clock.plus({ seconds: 1 }); // 60 seconds after the first read
    const after = await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] });
    expect(starts(after.slots)).not.toContain("20:00");
    expect(calendar.reads).toBe(2);
  });

  it("the month view and the date view share one read per month", async () => {
    await service.monthAvailability({ month: "2027-06", hours: 4, acts: ["piano"] });
    await service.dateSlots({ date: DATE, hours: 2, acts: ["piano"] });
    await service.dateSlots({ date: "2027-06-20", hours: 4, acts: ["piano"] });
    expect(calendar.reads).toBe(1);
    await service.dateSlots({ date: "2027-07-03", hours: 4, acts: ["piano"] });
    expect(calendar.reads).toBe(2);
  });

  it("fresh reads bypass the cache", async () => {
    await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] });
    calendar.blocking = evening();
    const fresh = await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] }, { fresh: true });
    expect(starts(fresh.slots)).not.toContain("20:00");
    expect(calendar.reads).toBe(2);
  });

  it("a failed read is not cached", async () => {
    calendar.failWith = new CalendarError("down", "other");
    await expect(service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] })).rejects.toBeInstanceOf(CalendarError);
    calendar.failWith = null;
    const ok = await service.dateSlots({ date: DATE, hours: 1, acts: ["piano"] });
    expect(ok.slots.length).toBeGreaterThan(0);
  });
});

describe("monthAvailability", () => {
  it("lists every date of the month and marks dates with a free slot", async () => {
    data.blocks = [{ start: local("2027-06-12T00:00"), end: local("2027-06-14T00:00") }];
    const { month, dates } = await service.monthAvailability({ month: "2027-06", hours: 4, acts: ["piano"] });
    expect(month).toBe("2027-06");
    expect(Object.keys(dates)).toHaveLength(30);
    // Now is 2027-06-01 12:00 local; 48 hours' notice makes 2027-06-03 12:00 the earliest start.
    expect(dates["2027-06-01"]).toBe(false);
    expect(dates["2027-06-02"]).toBe(false);
    expect(dates["2027-06-03"]).toBe(true);
    expect(dates["2027-06-11"]).toBe(true);
    expect(dates["2027-06-12"]).toBe(false);
    expect(dates["2027-06-13"]).toBe(false);
    expect(dates["2027-06-14"]).toBe(true);
  });

  it("does not read the calendar for a month entirely in the past", async () => {
    const { dates } = await service.monthAvailability({ month: "2026-01", hours: 4, acts: ["piano"] });
    expect(Object.values(dates).every((v) => v === false)).toBe(true);
    expect(calendar.reads).toBe(0);
  });
});

describe("GET /api/availability handler", () => {
  const call = (query: string) =>
    handleAvailabilityRequest(new URLSearchParams(query), () => service, () => {});

  it("returns slots for a date", async () => {
    const res = await call(`date=${DATE}&hours=4&acts=piano`);
    expect(res.status).toBe(200);
    const body = res.body as { date: string; slots: { start: string; end: string; label: string }[] };
    expect(body.date).toBe(DATE);
    for (const slot of body.slots) expect(Object.keys(slot).sort()).toEqual(["end", "label", "start"]);
  });

  it("returns dates for a month", async () => {
    const res = await call("month=2027-06&hours=4&acts=piano");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body as object).sort()).toEqual(["dates", "month"]);
  });

  it("never includes busy times or calendar details", async () => {
    calendar.blocking = [{ start: local("2027-06-12T15:00"), end: local("2027-06-12T16:00") }];
    const text = JSON.stringify((await call(`date=${DATE}&hours=4&acts=piano`)).body);
    expect(text).not.toMatch(/busy|calendar|summary|artist@|gigs@/i);
  });

  it.each([
    ["", ["hours", "acts"]],
    [`hours=4&acts=piano`, ["month"]],
    [`month=2027-06&date=${DATE}&hours=4&acts=piano`, ["month"]],
    [`month=2027-13&hours=4&acts=piano`, ["month"]],
    [`date=2027-02-30&hours=4&acts=piano`, ["date"]],
    [`date=${DATE}&hours=abc&acts=piano`, ["hours"]],
    [`date=${DATE}&hours=0&acts=piano`, ["hours"]],
    [`date=${DATE}&hours=4&acts=`, ["acts"]],
    [`date=${DATE}&hours=4&acts=piano,piano`, ["acts"]],
    [`date=${DATE}&hours=4&acts=PIANO`, ["acts"]],
  ])("400 for %s", async (query, fields) => {
    const res = await call(query);
    expect(res.status).toBe(400);
    const body = res.body as { error: string; fieldErrors: Record<string, string[]> };
    expect(body.error).toBe("invalid_request");
    for (const f of fields) expect(body.fieldErrors[f]?.length).toBeGreaterThan(0);
  });

  it.each([
    [`date=${DATE}&hours=4&acts=sax`, "acts"],
    // Piano only: the removed act is refused, alone or next to piano.
    [`date=${DATE}&hours=4&acts=dj`, "acts"],
    [`month=2027-06&hours=4&acts=piano,dj`, "acts"],
    [`date=${DATE}&hours=9&acts=piano`, "hours"],
    [`date=${DATE}&hours=0.5&acts=piano`, "hours"],
    [`date=${DATE}&hours=2.25&acts=piano`, "hours"],
  ])("400 for %s (checked against settings)", async (query, field) => {
    const res = await call(query);
    expect(res.status).toBe(400);
    expect((res.body as { fieldErrors: Record<string, string[]> }).fieldErrors[field]).toBeDefined();
  });

  it("rejects an inactive act", async () => {
    data.cfg.acts[0].isActive = false;
    expect((await call(`date=${DATE}&hours=4&acts=piano`)).status).toBe(400);
  });

  it("503 when a calendar cannot be read, never everything free", async () => {
    calendar.failWith = new CalendarError("No permission", "permission", "artist@example.com");
    expect(await call(`date=${DATE}&hours=4&acts=piano`)).toEqual({ status: 503, body: { error: "availability_unavailable" } });
    expect((await call("month=2027-06&hours=4&acts=piano")).status).toBe(503);
  });

  it("503 when the Gigs calendar is not set", async () => {
    data.cfg = config({ gigsCalendarId: null });
    expect((await call(`date=${DATE}&hours=4&acts=piano`)).status).toBe(503);
  });

  it("503 when the database cannot be read", async () => {
    data.loadConfig = async () => {
      throw new Error("Could not read settings");
    };
    expect((await call(`date=${DATE}&hours=4&acts=piano`)).status).toBe(503);
  });
});
