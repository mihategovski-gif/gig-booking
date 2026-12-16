// The public booking summary behind the status page and GET /api/bookings/[code]
// (plan sections 8.1 and 9.1, edge case 10).
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { normaliseCode, publicBooking, publicBookingJson, type PublicBookingRow } from "@/lib/booking-status";

const NOW = DateTime.fromISO("2027-06-01T10:00:00Z", { zone: "utc" });
const START = DateTime.fromISO("2027-06-12T18:00:00Z", { zone: "utc" });

function row(overrides: Partial<PublicBookingRow> = {}): PublicBookingRow {
  return {
    code: "K7M2Q9XWTA",
    status: "pending",
    actIds: ["piano"],
    start: START,
    end: START.plus({ hours: 4 }),
    expiresAt: NOW.plus({ hours: 72 }),
    eventType: "Wedding",
    venueName: "Lake Hotel",
    email: "ana@example.com",
    artistMessage: null,
    locale: "en",
    cancelledBy: null,
    ...overrides,
  };
}

describe("normaliseCode", () => {
  it("accepts codes from the booking alphabet, in any letter case and with spaces around", () => {
    expect(normaliseCode("K7M2Q9XWTA")).toBe("K7M2Q9XWTA");
    expect(normaliseCode(" k7m2q9xwta ")).toBe("K7M2Q9XWTA");
  });
  it("refuses anything that cannot be a code", () => {
    for (const bad of ["", "K7M2Q9XWT", "K7M2Q9XWTAB", "K7M2Q9XWT0", "K7M2Q9XWTI", "../admin", "K7M2Q9XWT%"]) expect(normaliseCode(bad)).toBeNull();
  });
});

describe("publicBooking", () => {
  it("returns the summary fields, with the answer deadline while pending", () => {
    const b = publicBooking(row(), NOW);
    expect(b.status).toBe("pending");
    expect(b.answerBy!.toMillis()).toBe(NOW.plus({ hours: 72 }).toMillis());
    expect(publicBookingJson(b)).toEqual({
      code: "K7M2Q9XWTA",
      status: "pending",
      acts: ["piano"],
      start: "2027-06-12T18:00:00Z",
      end: "2027-06-12T22:00:00Z",
      eventType: "Wedding",
      venueName: "Lake Hotel",
      email: "ana@example.com",
      artistMessage: null,
      answerBy: "2027-06-04T10:00:00Z",
    });
  });

  it("shows a lapsed hold as expired before the hourly job marks it", () => {
    const b = publicBooking(row({ expiresAt: NOW }), NOW);
    expect(b.status).toBe("expired");
    expect(b.answerBy).toBeNull();
  });

  it("other statuses are shown as stored, with the artist's message", () => {
    for (const status of ["accepted", "declined", "cancelled", "expired"] as const) {
      const b = publicBooking(row({ status, artistMessage: "See you!" }), NOW);
      expect([b.status, b.artistMessage, b.answerBy]).toEqual([status, "See you!", null]);
    }
  });

  it("never includes the phone, venue address, guests or notes", () => {
    const json = publicBookingJson(publicBooking(row(), NOW));
    expect(Object.keys(json).sort()).toEqual(["acts", "answerBy", "artistMessage", "code", "email", "end", "eventType", "start", "status", "venueName"]);
  });
});
