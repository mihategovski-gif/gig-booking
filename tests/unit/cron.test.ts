// The hourly job's route (secret check, responses) and its pure parts: which
// calendar events count as changed in Google, and reading them from Google.
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import type { AdminBooking } from "@/lib/admin-bookings";
import { appEventsFrom, type AppEvent } from "@/lib/calendar";
import { findMismatches, sameMismatch, summary, type JobOutcome, type JobReport } from "@/lib/cron";
import { checkCronAuth, handleCronRequest, MIN_CRON_SECRET_LENGTH } from "@/lib/cron-api";
import { calendarMismatchJson, parseCalendarMismatch } from "@/lib/db-mappers";

const SECRET = "s3cret-".repeat(6); // 42 characters
const NOW = DateTime.fromISO("2027-06-01T10:00:00Z", { zone: "utc" });

function report(ok = true): JobReport {
  return {
    startedAt: "2027-06-01T10:00:00Z",
    finishedAt: "2027-06-01T10:00:02Z",
    ok,
    expire: { ok: true, expired: ["AAAAAAAAAA"], more: false },
    calendarRetry: { ok: true, fixed: [], stillFailing: [], more: false },
    calendarCompare: ok ? { ok: true, checkedBookings: 2, checkedEvents: 2, flagged: [], cleared: [], stillFlagged: 0, unknownEvents: 0 } : { ok: false, error: "calendar: permission" },
    reviewRequests: { ok: true, sent: ["BBBBBBBBBB"], failed: [], more: false },
    retention: { ok: true, deleted: [], cutoff: "2026-06-01T10:00:00Z" },
    enquiryRetention: { ok: true, deleted: 0, cutoff: "2026-06-01T10:00:00Z" },
    rateLimits: { ok: true, deleted: 3 },
  };
}

describe("checkCronAuth", () => {
  it("accepts the right bearer secret only", () => {
    expect(checkCronAuth(`Bearer ${SECRET}`, SECRET)).toBe("ok");
    expect(checkCronAuth(`bearer   ${SECRET}  `, SECRET)).toBe("ok");
    expect(checkCronAuth(`Bearer ${SECRET}x`, SECRET)).toBe("unauthorized");
    expect(checkCronAuth(SECRET, SECRET)).toBe("unauthorized");
    expect(checkCronAuth(null, SECRET)).toBe("unauthorized");
    expect(checkCronAuth("Bearer ", SECRET)).toBe("unauthorized");
  });

  it("refuses everything while the server has no secret or a short one", () => {
    expect(checkCronAuth("Bearer anything", undefined)).toBe("not_configured");
    expect(checkCronAuth("Bearer ", "")).toBe("not_configured");
    const short = "x".repeat(MIN_CRON_SECRET_LENGTH - 1);
    expect(checkCronAuth(`Bearer ${short}`, short)).toBe("not_configured");
  });
});

describe("handleCronRequest", () => {
  const job = (outcome: JobOutcome) => ({
    run: async () => outcome,
  });
  const silent = () => {};

  it("runs the job with the right secret: 200 with the report, 500 when a task failed", async () => {
    let runs = 0;
    const getJob = () => ({ run: async () => (runs++, { status: "done" as const, report: report() }) });
    const okRes = await handleCronRequest({ authorization: `Bearer ${SECRET}` }, { secret: SECRET, getJob, log: silent });
    expect(okRes.status).toBe(200);
    expect(okRes.body).toMatchObject({ ok: true, expire: { expired: ["AAAAAAAAAA"] } });
    expect(runs).toBe(1);

    const failed = await handleCronRequest({ authorization: `Bearer ${SECRET}` }, { secret: SECRET, getJob: () => job({ status: "done", report: report(false) }), log: silent });
    expect(failed.status).toBe(500);
  });

  it("401 for a wrong secret, 503 without one, and never runs the job", async () => {
    let runs = 0;
    const getJob = () => ({ run: async () => (runs++, { status: "done" as const, report: report() }) });
    expect(await handleCronRequest({ authorization: "Bearer nope" }, { secret: SECRET, getJob, log: silent })).toEqual({ status: 401, body: { error: "unauthorized" } });
    const logs: string[] = [];
    expect(await handleCronRequest({ authorization: "Bearer nope" }, { secret: undefined, getJob, log: (l) => logs.push(l) })).toEqual({
      status: 503,
      body: { error: "cron_not_configured" },
    });
    expect(logs[0]).toMatch(/CRON_SECRET is not set/);
    expect(runs).toBe(0);
  });

  it("409 while another run is working; 503 when the job cannot start", async () => {
    expect(await handleCronRequest({ authorization: `Bearer ${SECRET}` }, { secret: SECRET, getJob: () => job({ status: "already_running" }), log: silent })).toEqual({
      status: 409,
      body: { error: "already_running" },
    });
    const broken = () => ({ run: async () => Promise.reject(new Error("database down")) });
    expect((await handleCronRequest({ authorization: `Bearer ${SECRET}` }, { secret: SECRET, getJob: broken, log: silent })).status).toBe(503);
  });
});

describe("summary", () => {
  it("is one line of counts, with failures named", () => {
    expect(summary(report())).toBe("expired 1; calendar retried 0 fixed, 0 still failing; calendar compared 0 flagged, 0 cleared, 0 still flagged; review requests 1 sent, 0 failed; deleted 0; closed enquiries deleted 0; rate-limit windows deleted 3 (2000 ms)");
    expect(summary(report(false))).toContain("calendar compared FAILED (calendar: permission)");
  });
});

// ---------------------------------------------------------------------------
// Task 3, pure
// ---------------------------------------------------------------------------

const START = DateTime.fromISO("2027-06-12T18:00:00Z", { zone: "utc" });

function booking(id: string, overrides: Partial<AdminBooking> = {}): AdminBooking {
  return {
    id,
    code: `CODE${id.padStart(6, "0")}`.slice(0, 10),
    status: "pending",
    source: "web",
    locale: "en",
    actIds: ["piano"],
    start: START,
    end: START.plus({ hours: 2 }),
    blockRange: { start: START.minus({ minutes: 30 }), end: START.plus({ hours: 2, minutes: 15 }) },
    expiresAt: NOW.plus({ days: 2 }),
    createdAt: NOW.minus({ hours: 1 }),
    decidedAt: null,
    eventType: "Wedding",
    venueName: "Hall",
    venueAddress: "Street 1",
    clientName: "Ana",
    email: "ana@example.com",
    phone: "070000000",
    guests: null,
    notes: null,
    artistMessage: null,
    googleEventId: `evt-${id}`,
    calendarSyncFailed: false,
    calendarMismatch: null,
    cancelledBy: null,
    cancelReason: null,
    changes: [],
    ...overrides,
  };
}

const event = (id: string, bookingId: string, overrides: Partial<AppEvent> = {}): AppEvent => ({
  id,
  bookingId,
  status: "tentative",
  start: START,
  end: START.plus({ hours: 2 }),
  ...overrides,
});

describe("findMismatches", () => {
  it("nothing to flag when every active booking has its own event at its own time", () => {
    const bookings = [booking("1"), booking("2", { status: "accepted" })];
    const events = [event("evt-1", "1"), event("evt-2", "2", { status: "confirmed" })];
    expect(findMismatches(bookings, events, NOW)).toEqual({ mismatches: new Map(), unknownEvents: 0 });
  });

  it("missing: the event is gone, or deleted in Google (cancelled)", () => {
    const { mismatches } = findMismatches([booking("1"), booking("2")], [event("evt-2", "2", { status: "cancelled" })], NOW);
    expect(mismatches.get("1")?.kind).toBe("missing");
    expect(mismatches.get("2")?.kind).toBe("missing");
  });

  it("moved: start or end changed in Google, with Google's times", () => {
    const later = START.plus({ hours: 1 });
    const { mismatches } = findMismatches(
      [booking("1"), booking("2")],
      [event("evt-1", "1", { start: later, end: later.plus({ hours: 2 }) }), event("evt-2", "2", { end: START.plus({ hours: 3 }) })],
      NOW,
    );
    expect(mismatches.get("1")).toEqual({ kind: "moved", eventStart: later, eventEnd: later.plus({ hours: 2 }) });
    expect(mismatches.get("2")?.kind).toBe("moved");
  });

  it("extra: a second copy, or an event left for a finished request; unknown bookings are only counted", () => {
    const { mismatches, unknownEvents } = findMismatches(
      [booking("1"), booking("2", { status: "declined", googleEventId: null })],
      [event("evt-1", "1"), event("copy", "1"), event("left", "2"), event("orphan", "999")],
      NOW,
    );
    expect(mismatches.get("1")?.kind).toBe("extra");
    expect(mismatches.get("2")?.kind).toBe("extra");
    expect(unknownEvents).toBe(1);
  });

  it("does not flag an event whose active booking has not saved its id yet (written right now)", () => {
    // Add gig or a booking request: Google has created the event, the booking does not point at it yet.
    const { mismatches } = findMismatches(
      [booking("1", { googleEventId: null }), booking("2", { status: "pending", googleEventId: null })],
      [event("new-1", "1"), event("new-2", "2")],
      NOW,
    );
    expect(mismatches.size).toBe(0);
  });

  it("skips what task 2 handles and gigs that are over", () => {
    const { mismatches } = findMismatches(
      [
        booking("1", { calendarSyncFailed: true }), // write failed: retried, not flagged
        booking("2", { status: "declined" }), // finished but still points at its event: task 2 deletes it
        booking("3", { status: "accepted", start: NOW.minus({ hours: 3 }), end: NOW.minus({ hours: 1 }) }), // over
        booking("4", { googleEventId: null }), // no event yet: task 2 creates it
      ],
      [event("evt-2", "2"), event("other", "1")],
      NOW,
    );
    expect(mismatches.size).toBe(0);
  });
});

describe("sameMismatch and the stored form", () => {
  it("compares kind and Google's times, not when it was seen", () => {
    const stored = { kind: "moved" as const, detectedAt: NOW, eventStart: START, eventEnd: START.plus({ hours: 2 }) };
    expect(sameMismatch(stored, { kind: "moved", eventStart: START, eventEnd: START.plus({ hours: 2 }) })).toBe(true);
    expect(sameMismatch(stored, { kind: "moved", eventStart: START, eventEnd: START.plus({ hours: 3 }) })).toBe(false);
    expect(sameMismatch(stored, { kind: "missing", eventStart: null, eventEnd: null })).toBe(false);
    expect(sameMismatch(null, null)).toBe(true);
    expect(sameMismatch(stored, null)).toBe(false);
    expect(sameMismatch(null, { kind: "extra", eventStart: null, eventEnd: null })).toBe(false);
  });

  it("round-trips through the jsonb column", () => {
    const m = { kind: "moved" as const, detectedAt: NOW, eventStart: START, eventEnd: START.plus({ hours: 2 }) };
    const back = parseCalendarMismatch(calendarMismatchJson(m));
    expect(back && sameMismatch(back, m)).toBe(true);
    expect(back!.detectedAt.toMillis()).toBe(NOW.toMillis());
    expect(parseCalendarMismatch(null)).toBeNull();
    expect(parseCalendarMismatch({ kind: "weird" })).toBeNull();
    expect(calendarMismatchJson(null)).toBeNull();
  });
});

describe("appEventsFrom", () => {
  it("keeps only the app's events (bookingId property), with their status and times", () => {
    const events = appEventsFrom(
      [
        { id: "a", status: "tentative", start: { dateTime: "2027-06-12T20:00:00+02:00" }, end: { dateTime: "2027-06-12T22:00:00+02:00" }, extendedProperties: { private: { bookingId: "b1" } } },
        { id: "b", status: "cancelled", extendedProperties: { private: { bookingId: "b2" } } },
        { id: "c", status: "confirmed", start: { dateTime: "2027-06-12T10:00:00Z" }, end: { dateTime: "2027-06-12T11:00:00Z" } }, // hand-made
        { id: "d", start: { date: "2027-06-13" }, end: { date: "2027-06-14" }, extendedProperties: { private: { bookingId: "b3" } } },
      ],
      "Europe/Skopje",
    );
    expect(events.map((e) => [e.id, e.bookingId, e.status])).toEqual([
      ["a", "b1", "tentative"],
      ["b", "b2", "cancelled"],
      ["d", "b3", "confirmed"],
    ]);
    expect(events[0].start!.toMillis()).toBe(START.toMillis());
    expect(events[1].start).toBeNull();
    expect(events[2].start!.toISO()).toBe("2027-06-12T22:00:00.000Z"); // local midnight
  });
});
