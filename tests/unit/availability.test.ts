import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import {
  blockRangeFor,
  bookingBusyIntervals,
  buffersFor,
  getFreeSlots,
  mergeIntervals,
  type BookingStatus,
  type GetFreeSlotsInput,
  type Interval,
} from "@/lib/availability";
import { formatSlotLabel, wallClockToUtc } from "@/lib/time";
import type { BookableHours } from "@/lib/types";

const ZONE = "Europe/Skopje";

// Defaults from plan section 4 and the seed data.
const settings: GetFreeSlotsInput["settings"] = {
  timezone: ZONE,
  slotStepMin: 30,
  minNoticeHours: 48,
  horizonDays: 540,
};

// Piano is the only act (seed data: setup 30, teardown 15).
const actConfig = [{ id: "piano", setupMin: 30, teardownMin: 15 }];
// The same act after the artist lengthens its buffers in settings.
const longBuffers = [{ id: "piano", setupMin: 90, teardownMin: 60 }];

function weekHours(overrides: Partial<Record<number, Partial<BookableHours>>> = {}): BookableHours[] {
  return [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday,
    opensAt: "10:00:00",
    closesAt: "02:00:00",
    isClosed: false,
    ...overrides[weekday],
  }));
}

const utc = (iso: string) => DateTime.fromISO(iso, { zone: "utc" });
/** Local wall-clock time in the artist's zone, as a UTC DateTime. */
const local = (iso: string) => DateTime.fromISO(iso, { zone: ZONE }).toUTC();

// 2027-06-12 is a Saturday, well past the notice period from this "now".
const NOW = utc("2027-06-01T10:00:00Z");
const DATE = "2027-06-12";

function slots(overrides: Partial<GetFreeSlotsInput> = {}): Interval[] {
  return getFreeSlots({
    date: DATE,
    hours: 4,
    acts: ["piano"],
    settings,
    bookableHours: weekHours(),
    actConfig,
    busy: [],
    now: NOW,
    ...overrides,
  });
}

const labels = (result: Interval[]) => result.map((s) => formatSlotLabel(s, ZONE));
const startTimes = (result: Interval[]) => result.map((s) => s.start.setZone(ZONE).toFormat("HH:mm"));

function halfHourStarts(from: string, to: string): string[] {
  const out: string[] = [];
  let t = DateTime.fromISO(`2000-01-01T${from}`);
  const end = to < from ? DateTime.fromISO(`2000-01-02T${to}`) : DateTime.fromISO(`2000-01-01T${to}`);
  while (t <= end) {
    out.push(t.toFormat("HH:mm"));
    t = t.plus({ minutes: 30 });
  }
  return out;
}

describe("getFreeSlots: empty and full days", () => {
  it("returns every step in the window on an empty day", () => {
    const result = slots();
    // Window 10:00 to 02:00, 4-hour gig: starts 10:00 to 22:00 every 30 minutes.
    expect(startTimes(result)).toEqual(halfHourStarts("10:00", "22:00"));
    expect(result).toHaveLength(25);
    expect(result[0].start.toISO()).toBe("2027-06-12T08:00:00.000Z");
    expect(labels(result)[0]).toBe("10:00 – 14:00");
    for (const slot of result) {
      expect(slot.end.diff(slot.start, "hours").hours).toBe(4);
    }
  });

  it("returns no slots on a fully busy day", () => {
    const busy = [{ start: local("2027-06-12T00:00"), end: local("2027-06-13T12:00") }];
    expect(slots({ busy })).toEqual([]);
  });
});

describe("getFreeSlots: busy events and buffers", () => {
  // Busy from 15:00 to 16:00 local, 2-hour gig.
  const busy = [{ start: local("2027-06-12T15:00"), end: local("2027-06-12T16:00") }];

  it("splits the day around a busy event, with buffers shrinking both sides", () => {
    const result = slots({ hours: 2, acts: ["piano"], busy });
    // Piano: setup 30, teardown 15. Before: start + 2h + 15min <= 15:00, so last start 12:30.
    // After: start - 30min >= 16:00, so first start 16:30. Window end 02:00 - 2h = 00:00.
    expect(startTimes(result)).toEqual([...halfHourStarts("10:00", "12:30"), ...halfHourStarts("16:30", "00:00")]);
  });

  it("a gig may end exactly where a busy interval starts once buffers are included", () => {
    // Busy starts 15:00; piano gig 12:45 would end at 14:45 + 15 teardown = 15:00 exactly.
    const result = slots({ hours: 2, acts: ["piano"], busy, settings: { ...settings, slotStepMin: 15 } });
    expect(startTimes(result)).toContain("12:45");
    expect(startTimes(result)).not.toContain("13:00");
  });

  it("larger setup and teardown buffers remove more starts in the same gap", () => {
    const piano = startTimes(slots({ hours: 2, acts: ["piano"], busy }));
    const long = startTimes(slots({ hours: 2, acts: ["piano"], busy, actConfig: longBuffers }));
    // Setup 90, teardown 60. Last start before 12:00, first start after 17:30.
    expect(long).toEqual([...halfHourStarts("10:00", "12:00"), ...halfHourStarts("17:30", "00:00")]);
    expect(long.length).toBeLessThan(piano.length);
    expect(long.every((t) => piano.includes(t))).toBe(true);
  });

  it("uses the largest buffers if a booking ever has more than one act", () => {
    // Only piano is offered; the acts table could hold another act later (plan section 4).
    const withSecondAct = [...actConfig, { id: "second", setupMin: 90, teardownMin: 60 }];
    expect(buffersFor(["piano", "second"], withSecondAct)).toEqual({ setupMin: 90, teardownMin: 60 });
    const both = startTimes(slots({ hours: 2, acts: ["piano", "second"], busy, actConfig: withSecondAct }));
    const long = startTimes(slots({ hours: 2, acts: ["piano"], busy, actConfig: longBuffers }));
    expect(both).toEqual(long);
  });
});

describe("getFreeSlots: gigs crossing midnight", () => {
  it("offers a gig crossing midnight on its start date", () => {
    const result = slots({ hours: 4, acts: ["piano"] });
    const last = result[result.length - 1];
    expect(formatSlotLabel(last, ZONE)).toBe("22:00 – 02:00");
    expect(last.end.setZone(ZONE).toISODate()).toBe("2027-06-13");
  });

  it("blocks the early hours of the next date", () => {
    // Saturday 22:00 to Sunday 02:00 piano gig. Its block range runs 21:30 to 02:15.
    const gig = { start: local("2027-06-12T22:00"), end: local("2027-06-13T02:00") };
    // Open Sunday (weekday 7) from 00:00 to 06:00 so the early hours are bookable.
    const bookableHours = weekHours({ 7: { opensAt: "00:00", closesAt: "06:00" } });

    const busy = [blockRangeFor(gig, buffersFor(["piano"], actConfig))];
    const piano = slots({ date: "2027-06-13", hours: 1, acts: ["piano"], busy, bookableHours });
    // Setup 30 min after 02:15 means 02:45, so 03:00 on the half hour; the gig must end by 06:00.
    expect(startTimes(piano)).toEqual(["03:00", "03:30", "04:00", "04:30", "05:00"]);

    // With 90/60 buffers the same gig blocks until 03:00, and setup 90 min means 04:30.
    const longBusy = [blockRangeFor(gig, buffersFor(["piano"], longBuffers))];
    const long = slots({ date: "2027-06-13", hours: 1, acts: ["piano"], busy: longBusy, bookableHours, actConfig: longBuffers });
    expect(startTimes(long)).toEqual(["04:30", "05:00"]);
    // A later booking with the default buffers next to that longer block: first start 03:30.
    const nextToLong = slots({ date: "2027-06-13", hours: 1, acts: ["piano"], busy: longBusy, bookableHours });
    expect(startTimes(nextToLong)).toEqual(["03:30", "04:00", "04:30", "05:00"]);

    const free = slots({ date: "2027-06-13", hours: 1, acts: ["piano"], bookableHours });
    expect(startTimes(free)[0]).toBe("00:00");
  });
});

describe("getFreeSlots: bookings in the busy list", () => {
  // A piano booking 20:00 to 00:00 with its buffers.
  const gig = { start: local("2027-06-12T20:00"), end: local("2027-06-13T00:00") };
  const blockRange = blockRangeFor(gig, buffersFor(["piano"], actConfig));
  const later = NOW.plus({ hours: 72 });
  const earlier = NOW.minus({ minutes: 1 });

  function slotsWithBooking(status: BookingStatus, expiresAt: DateTime): Interval[] {
    const busy = mergeIntervals(bookingBusyIntervals([{ status, expiresAt, blockRange }], NOW));
    return slots({ busy });
  }

  it("a pending booking blocks", () => {
    const result = startTimes(slotsWithBooking("pending", later));
    expect(result).not.toContain("20:00");
    expect(result.length).toBeLessThan(25);
  });

  it("an accepted booking blocks", () => {
    expect(startTimes(slotsWithBooking("accepted", earlier))).not.toContain("20:00");
  });

  it.each(["declined", "cancelled", "expired"] as const)("a booking with status %s does not block", (status) => {
    expect(slotsWithBooking(status, later)).toHaveLength(25);
  });

  it("a lapsed pending booking (expires_at passed, job not run) does not block", () => {
    expect(slotsWithBooking("pending", earlier)).toHaveLength(25);
    // Expiring exactly now counts as lapsed.
    expect(slotsWithBooking("pending", NOW)).toHaveLength(25);
  });
});

describe("getFreeSlots: notice and horizon", () => {
  it("enforces the minimum notice", () => {
    // Now is 2027-06-10 15:00 local, so the earliest start is 2027-06-12 15:00 local.
    const now = local("2027-06-10T15:00");
    const result = slots({ now });
    expect(startTimes(result)[0]).toBe("15:00");
    expect(result[0].start.equals(now.plus({ hours: 48 }))).toBe(true);
    // The day before has nothing left: its window ends 02:00 on 2027-06-12.
    expect(slots({ now, date: "2027-06-11" })).toEqual([]);
    // Past dates return nothing.
    expect(slots({ now, date: "2027-06-01" })).toEqual([]);
  });

  it("enforces the booking horizon in the artist's timezone", () => {
    // 22:30 UTC on 1 June is already 2 June in Skopje.
    const now = utc("2027-06-01T22:30:00Z");
    const lastDate = DateTime.fromISO("2027-06-02").plus({ days: 540 }).toISODate()!;
    const dayAfter = DateTime.fromISO(lastDate).plus({ days: 1 }).toISODate()!;
    expect(slots({ now, date: lastDate })).toHaveLength(25);
    expect(slots({ now, date: dayAfter })).toEqual([]);
  });
});

describe("getFreeSlots: weekdays", () => {
  it("returns nothing on a closed weekday", () => {
    const bookableHours = weekHours({ 6: { isClosed: true } });
    expect(slots({ bookableHours })).toEqual([]); // Saturday
    expect(slots({ bookableHours, date: "2027-06-13" })).toHaveLength(25); // Sunday
  });

  it("returns nothing for a weekday with no bookable-hours row", () => {
    const bookableHours = weekHours().filter((h) => h.weekday !== 6);
    expect(slots({ bookableHours })).toEqual([]);
  });

  it("uses a same-day window when closing is after opening", () => {
    const bookableHours = weekHours({ 6: { opensAt: "12:00", closesAt: "18:00" } });
    expect(startTimes(slots({ bookableHours }))).toEqual(["12:00", "12:30", "13:00", "13:30", "14:00"]);
  });
});

describe("getFreeSlots: clock-change dates (edge case 6)", () => {
  const night = weekHours({ 7: { opensAt: "00:00", closesAt: "06:00" } });
  const winterNow = utc("2027-01-01T00:00:00Z");
  const summerNow = utc("2027-09-01T00:00:00Z");

  it("2027-03-28: skips non-existent starts and labels real end times across 03:00", () => {
    // Clocks jump from 02:00 to 03:00. 02:00 and 02:30 do not exist.
    const result = slots({ date: "2027-03-28", hours: 2, bookableHours: night, now: winterNow });
    expect(labels(result)).toEqual([
      "00:00 – 03:00",
      "00:30 – 03:30",
      "01:00 – 04:00",
      "01:30 – 04:30",
      "03:00 – 05:00",
      "03:30 – 05:30",
      "04:00 – 06:00",
    ]);
    for (const slot of result) {
      expect(slot.end.diff(slot.start, "hours").hours).toBe(2);
    }
  });

  it("2027-10-31: uses the first occurrence of the repeated hour and labels real end times", () => {
    // Clocks go back from 03:00 to 02:00. 02:00 to 02:59 happens twice.
    const result = slots({ date: "2027-10-31", hours: 2, bookableHours: night, now: summerNow });
    expect(labels(result)).toEqual([
      "00:00 – 02:00",
      "00:30 – 02:30",
      "01:00 – 02:00",
      "01:30 – 02:30",
      "02:00 – 03:00",
      "02:30 – 03:30",
      "03:00 – 05:00",
      "03:30 – 05:30",
      "04:00 – 06:00",
    ]);
    const twoAm = result.find((s) => formatSlotLabel(s, ZONE).startsWith("02:00"))!;
    expect(twoAm.start.toISO()).toBe("2027-10-31T00:00:00.000Z"); // 02:00 summer time
    for (const slot of result) {
      expect(slot.end.diff(slot.start, "hours").hours).toBe(2);
    }
  });

  it("2027-03-27: a late gig with the default window ends at the real instant 02:00 would have been", () => {
    const result = slots({ date: "2027-03-27", hours: 4, acts: ["piano"], now: winterNow });
    const last = result[result.length - 1];
    expect(formatSlotLabel(last, ZONE)).toBe("22:00 – 03:00");
    expect(last.start.toISO()).toBe("2027-03-27T21:00:00.000Z");
    expect(last.end.toISO()).toBe("2027-03-28T01:00:00.000Z");
  });

  it("2027-10-30: a late gig with the default window ends at the first 02:00", () => {
    const result = slots({ date: "2027-10-30", hours: 4, acts: ["piano"], now: summerNow });
    const last = result[result.length - 1];
    expect(formatSlotLabel(last, ZONE)).toBe("22:00 – 02:00");
    expect(last.end.toISO()).toBe("2027-10-31T00:00:00.000Z");
  });
});

describe("getFreeSlots: input checks", () => {
  it("rejects an empty act list, an unknown act, a bad date and a bad length", () => {
    expect(() => slots({ acts: [] })).toThrow();
    expect(() => slots({ acts: ["violin"] })).toThrow();
    expect(() => slots({ date: "2027-02-30" })).toThrow();
    expect(() => slots({ date: "12.06.2027" })).toThrow();
    expect(() => slots({ hours: 0 })).toThrow();
  });
});

describe("time helpers", () => {
  it("wallClockToUtc returns null for a skipped time and the first occurrence of a repeated one", () => {
    expect(wallClockToUtc({ year: 2027, month: 3, day: 28, hour: 2, minute: 30 }, ZONE)).toBeNull();
    expect(wallClockToUtc({ year: 2027, month: 10, day: 31, hour: 2, minute: 30 }, ZONE)!.toISO()).toBe(
      "2027-10-31T00:30:00.000Z",
    );
    expect(wallClockToUtc({ year: 2027, month: 6, day: 12, hour: 20, minute: 0 }, ZONE)!.toISO()).toBe(
      "2027-06-12T18:00:00.000Z",
    );
  });
});

describe("busy list helpers", () => {
  it("mergeIntervals sorts and merges overlapping and touching intervals", () => {
    const merged = mergeIntervals([
      { start: utc("2027-06-12T12:00:00Z"), end: utc("2027-06-12T13:00:00Z") },
      { start: utc("2027-06-12T08:00:00Z"), end: utc("2027-06-12T10:00:00Z") },
      { start: utc("2027-06-12T09:30:00Z"), end: utc("2027-06-12T11:00:00Z") },
      { start: utc("2027-06-12T11:00:00Z"), end: utc("2027-06-12T11:30:00Z") },
    ]);
    expect(merged.map((i) => [i.start.toISO(), i.end.toISO()])).toEqual([
      ["2027-06-12T08:00:00.000Z", "2027-06-12T11:30:00.000Z"],
      ["2027-06-12T12:00:00.000Z", "2027-06-12T13:00:00.000Z"],
    ]);
  });
});
