import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { busyFromFreeBusy, busyFromGigsEvents, CalendarError, toCalendarError } from "@/lib/calendar";
import { mapSettingsRow, parseTstzRange } from "@/lib/db-mappers";
import { parseArgs, validate } from "@/scripts/calendar/args";

const ZONE = "Europe/Skopje";
const iso = (d: DateTime) => d.toUTC().toISO();

describe("busyFromFreeBusy", () => {
  it("keeps only time ranges", () => {
    const busy = busyFromFreeBusy(
      { calendars: { a: { busy: [{ start: "2027-06-12T18:00:00Z", end: "2027-06-12T20:00:00Z" }] } } },
      ["a"],
    );
    expect(busy.map((b) => [iso(b.start), iso(b.end)])).toEqual([["2027-06-12T18:00:00.000Z", "2027-06-12T20:00:00.000Z"]]);
    expect(Object.keys(busy[0]).sort()).toEqual(["end", "start"]);
  });

  it("fails the whole read when a calendar is not shared (Google reports notFound)", () => {
    const run = () =>
      busyFromFreeBusy({ calendars: { a: { busy: [], errors: [{ domain: "global", reason: "notFound" }] } } }, ["a"]);
    expect(run).toThrow(CalendarError);
    try {
      run();
    } catch (e) {
      expect((e as CalendarError).kind).toBe("not_found");
      expect((e as CalendarError).calendarId).toBe("a");
    }
  });

  it("fails when a calendar is missing from the answer", () => {
    expect(() => busyFromFreeBusy({ calendars: {} }, ["a"])).toThrow(CalendarError);
  });
});

describe("busyFromGigsEvents (edge case 3)", () => {
  const timed = (start: string, end: string) => ({ start: { dateTime: start }, end: { dateTime: end } });

  it("a hand-made event blocks", () => {
    const busy = busyFromGigsEvents([timed("2027-06-12T20:00:00+02:00", "2027-06-12T23:00:00+02:00")], ZONE);
    expect(busy.map((b) => iso(b.start))).toEqual(["2027-06-12T18:00:00.000Z"]);
  });

  it("ignores events the app created, even if their booking was declined and the delete failed", () => {
    const appEvent = {
      ...timed("2027-06-12T20:00:00+02:00", "2027-06-12T23:00:00+02:00"),
      extendedProperties: { private: { bookingId: "4f0c..." } },
    };
    expect(busyFromGigsEvents([appEvent], ZONE)).toEqual([]);
  });

  it("ignores cancelled events and events marked Free", () => {
    const t = timed("2027-06-12T20:00:00+02:00", "2027-06-12T23:00:00+02:00");
    expect(busyFromGigsEvents([{ ...t, status: "cancelled" }, { ...t, transparency: "transparent" }], ZONE)).toEqual([]);
  });

  it("an all-day event runs from local midnight to local midnight", () => {
    const busy = busyFromGigsEvents([{ start: { date: "2027-03-28" }, end: { date: "2027-03-29" } }], ZONE);
    // 2027-03-28 is a clock-change day: 00:00 is UTC+1, the next midnight UTC+2.
    expect(busy.map((b) => [iso(b.start), iso(b.end)])).toEqual([["2027-03-27T23:00:00.000Z", "2027-03-28T22:00:00.000Z"]]);
  });
});

describe("toCalendarError", () => {
  it.each([
    [{ response: { status: 404 } }, "not_found"],
    [{ response: { status: 403 }, message: "Forbidden" }, "permission"],
    [{ code: 403, message: "Rate Limit Exceeded" }, "other"],
    [{ response: { status: 401 } }, "auth"],
    [new Error("invalid_grant: Invalid JWT Signature."), "auth"],
    [new Error("socket hang up"), "other"],
  ])("%o is %s", (error, kind) => {
    expect(toCalendarError(error).kind).toBe(kind);
  });
});

describe("database row mapping", () => {
  it("parses a tstzrange literal from PostgREST", () => {
    const r = parseTstzRange('["2027-06-12 16:30:00+00","2027-06-12 23:00:00+00")');
    expect([iso(r.start), iso(r.end)]).toEqual(["2027-06-12T16:30:00.000Z", "2027-06-12T23:00:00.000Z"]);
  });

  it("parses a range with other offsets and fractions", () => {
    const r = parseTstzRange('["2027-06-12 18:30:00.5+02","2027-06-13 01:00:00+02")');
    expect([iso(r.start), iso(r.end)]).toEqual(["2027-06-12T16:30:00.500Z", "2027-06-12T23:00:00.000Z"]);
  });

  it("maps the settings row, including numeric strings", () => {
    const s = mapSettingsRow({
      timezone: "Europe/Skopje", slot_step_min: 30, duration_step_min: 30, min_hours: "1.0", max_hours: "8.0",
      min_notice_hours: 48, horizon_days: 540, pending_expiry_hours: 72, review_link_days: 60,
      blocking_calendar_ids: ["a@example.com"], gigs_calendar_id: null, social_links: {}, service_area: "",
    });
    expect(s.minHours).toBe(1);
    expect(s.maxHours).toBe(8);
    expect(s.blockingCalendarIds).toEqual(["a@example.com"]);
    expect(s.gigsCalendarId).toBeNull();
  });
});

describe("npm run calendar:set arguments", () => {
  it("parses both forms", () => {
    expect(parseArgs(["--blocking", "a@gmail.com,b@group.calendar.google.com", "--gigs=c@group.calendar.google.com"])).toEqual({
      blocking: ["a@gmail.com", "b@group.calendar.google.com"],
      gigs: "c@group.calendar.google.com",
    });
  });

  it("accepts real-looking calendar IDs", () => {
    expect(() => validate(["artist@gmail.com"], "abc123@group.calendar.google.com")).not.toThrow();
  });

  it("refuses placeholders and anything that is not a calendar ID", () => {
    expect(() => validate(["HIS-DEFAULT-CALENDAR-ID"], "x@group.calendar.google.com")).toThrow(/does not look like/);
    expect(() => validate(["a@gmail.com"], "HIS-GIGS-CALENDAR-ID")).toThrow(/does not look like/);
  });

  it("refuses the Gigs calendar as a blocking calendar", () => {
    expect(() => validate(["a@gmail.com"], "a@gmail.com")).toThrow(/separate calendar/);
  });

  it("refuses unknown options", () => {
    expect(() => parseArgs(["--calendar", "x"])).toThrow(/Unknown option/);
  });
});
