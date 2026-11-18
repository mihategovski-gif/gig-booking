import { DateTime } from "luxon";
import { describe, expect, it, vi } from "vitest";
import { AvailabilityInputError } from "@/lib/availability-service";
import { CODE_ALPHABET, CODE_LENGTH, generateBookingCode, holdExpiresAt, type BookingService } from "@/lib/bookings";
import { handleCreateBooking } from "@/lib/bookings-api";
import { bookingEventResource, CalendarError, googleCalendarWriter } from "@/lib/calendar";
import { clientIp, createRateLimiter } from "@/lib/rate-limit";
import type { calendar_v3 } from "@googleapis/calendar";

const utc = (s: string) => DateTime.fromISO(s, { zone: "utc" });

describe("booking codes", () => {
  it("are 10 characters from the unambiguous alphabet", () => {
    expect(CODE_ALPHABET).toHaveLength(31);
    expect(CODE_ALPHABET).not.toMatch(/[01ILO]/);
    const codes = Array.from({ length: 500 }, generateBookingCode);
    for (const code of codes) expect(code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`));
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe("holdExpiresAt (edge case 2)", () => {
  const now = utc("2027-06-01T10:00:00Z");
  it("is now + pending expiry when the gig is far away", () => {
    expect(holdExpiresAt(now, utc("2027-07-01T18:00:00Z"), 72).toISO()).toBe(utc("2027-06-04T10:00:00Z").toISO());
  });
  it("is 24 hours before the gig when that comes first", () => {
    expect(holdExpiresAt(now, now.plus({ hours: 50 }), 72).toISO()).toBe(now.plus({ hours: 26 }).toISO());
  });
});

describe("bookingEventResource", () => {
  const input = {
    bookingId: "b-1",
    title: "Диџеј + Пијано · Свадба",
    start: utc("2027-06-12T18:00:00Z"),
    end: utc("2027-06-12T22:00:00Z"),
    zone: "Europe/Skopje",
    location: "Хотел Езеро, Кеј 1, Охрид",
    description: "Код: K7M2Q9XWTA",
  };
  it("a pending booking is a tentative event titled PENDING · <acts> · <event type>", () => {
    const e = bookingEventResource({ ...input, confirmed: false });
    expect(e.summary).toBe("PENDING · Диџеј + Пијано · Свадба");
    expect(e.status).toBe("tentative");
    expect(e.transparency).toBe("opaque");
    expect(e.start).toEqual({ dateTime: "2027-06-12T20:00:00+02:00", timeZone: "Europe/Skopje" });
    expect(e.end).toEqual({ dateTime: "2027-06-13T00:00:00+02:00", timeZone: "Europe/Skopje" });
    expect(e.location).toBe(input.location);
    expect(e.extendedProperties).toEqual({ private: { bookingId: "b-1" } });
  });
  it("a confirmed booking drops the prefix", () => {
    const e = bookingEventResource({ ...input, confirmed: true });
    expect(e.summary).toBe("Диџеј + Пијано · Свадба");
    expect(e.status).toBe("confirmed");
  });
});

describe("googleCalendarWriter", () => {
  function api(overrides: { insert?: () => unknown; delete?: () => unknown }) {
    return { events: { insert: vi.fn(overrides.insert), delete: vi.fn(overrides.delete) } } as unknown as calendar_v3.Calendar;
  }
  const input = {
    bookingId: "b-1", confirmed: false, title: "DJ · Party", start: utc("2027-06-12T18:00:00Z"),
    end: utc("2027-06-12T20:00:00Z"), zone: "Europe/Skopje", location: "", description: "",
  };

  it("creates the event without notifying anyone and returns its id", async () => {
    const a = api({ insert: async () => ({ data: { id: "evt-9" } }) });
    expect(await googleCalendarWriter(a).createBookingEvent("gigs@x", input)).toBe("evt-9");
    expect(a.events.insert).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "gigs@x", sendUpdates: "none" }));
  });
  it("turns a refused write into a CalendarError", async () => {
    const a = api({ insert: async () => Promise.reject(Object.assign(new Error("Forbidden"), { status: 403 })) });
    await expect(googleCalendarWriter(a).createBookingEvent("gigs@x", input)).rejects.toMatchObject({ kind: "permission" });
  });
  it("treats an event that is already gone as deleted", async () => {
    const gone = api({ delete: async () => Promise.reject(Object.assign(new Error("Gone"), { status: 410 })) });
    await expect(googleCalendarWriter(gone).deleteEvent("gigs@x", "evt-1")).resolves.toBeUndefined();
    const denied = api({ delete: async () => Promise.reject(Object.assign(new Error("Forbidden"), { status: 403 })) });
    await expect(googleCalendarWriter(denied).deleteEvent("gigs@x", "evt-1")).rejects.toBeInstanceOf(CalendarError);
  });
});

describe("rate limit", () => {
  it("allows 5 requests per key per hour, then refuses until the window moves on", () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 5, windowMs: 3_600_000, now: () => now });
    for (let i = 0; i < 5; i++) expect(limiter.hit("1.2.3.4")).toBe(true);
    expect(limiter.hit("1.2.3.4")).toBe(false);
    expect(limiter.hit("5.6.7.8")).toBe(true); // per IP
    now = 3_599_999;
    expect(limiter.hit("1.2.3.4")).toBe(false);
    now = 3_600_000;
    expect(limiter.hit("1.2.3.4")).toBe(true);
  });

  it("forgets the oldest keys beyond its size limit", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => 0, maxKeys: 2 });
    limiter.hit("a");
    limiter.hit("b");
    limiter.hit("c");
    expect(limiter.hit("a")).toBe(true);
    expect(limiter.hit("c")).toBe(false);
  });

  it("reads the client IP from the host's headers", () => {
    expect(clientIp(new Headers({ "x-nf-client-connection-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1" }))).toBe("9.9.9.9");
    expect(clientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 10.0.0.1" }))).toBe("1.1.1.1");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});

describe("POST /api/bookings handler", () => {
  const valid = {
    acts: ["dj"],
    hours: 4,
    start: "2027-06-12T18:00:00Z",
    clientName: "Ana Petrovska",
    email: "ana@example.com",
    phone: "070123456",
    eventType: "Wedding",
    venueName: "Lake Hotel",
    venueAddress: "Quay 1, Ohrid",
    guests: 180,
    notes: "",
    locale: "en",
    consent: true,
    website: "",
  };

  function setup(createRequest: BookingService["createRequest"] = async () => ({ kind: "created", code: "K7M2Q9XWTA", statusUrl: "/en/booking/K7M2Q9XWTA" })) {
    const service = { createRequest: vi.fn(createRequest) };
    const limiter = createRateLimiter({ limit: 5, windowMs: 3_600_000 });
    const logs: string[] = [];
    const call = (body: unknown, ip = "1.2.3.4") =>
      handleCreateBooking({ body, ip }, { getService: () => service as unknown as BookingService, limiter, log: (l) => logs.push(l) });
    return { service, call, logs };
  }

  it("201 with the code and status URL", async () => {
    const { call, service } = setup();
    expect(await call(valid)).toEqual({ status: 201, body: { code: "K7M2Q9XWTA", statusUrl: "/en/booking/K7M2Q9XWTA" } });
    expect(service.createRequest).toHaveBeenCalledWith(expect.objectContaining({ email: "ana@example.com", acts: ["dj"] }));
  });

  it("a filled honeypot gets a fake 201 and nothing is created or counted", async () => {
    const { call, service } = setup();
    for (let i = 0; i < 10; i++) {
      const res = await call({ ...valid, website: "http://spam.example" });
      expect(res.status).toBe(201);
      const body = res.body as { code: string; statusUrl: string };
      expect(body.code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{10}$`));
      expect(body.statusUrl).toBe(`/en/booking/${body.code}`);
    }
    expect(service.createRequest).not.toHaveBeenCalled();
    expect((await call(valid)).status).toBe(201); // the honeypot hits did not use up the limit
  });

  it("429 after 5 requests from one IP in an hour", async () => {
    const { call, service } = setup();
    for (let i = 0; i < 5; i++) expect((await call(valid)).status).toBe(201);
    expect(await call(valid)).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect((await call(valid, "5.6.7.8")).status).toBe(201);
    expect(service.createRequest).toHaveBeenCalledTimes(6);
  });

  it.each([
    [{ ...valid, email: "not-an-email" }, "email"],
    [{ ...valid, phone: "12" }, "phone"],
    [{ ...valid, consent: false }, "consent"],
    [{ ...valid, acts: [] }, "acts"],
    [{ ...valid, start: "2027-06-12 20:00" }, "start"],
    [{ ...valid, clientName: "   " }, "clientName"],
    [{ ...valid, guests: 0 }, "guests"],
    [{ ...valid, locale: "de" }, "locale"],
  ])("400 with field errors for %o", async (body, field) => {
    const { call, service } = setup();
    const res = await call(body);
    expect(res.status).toBe(400);
    expect((res.body as { fieldErrors: Record<string, string[]> }).fieldErrors[field]?.length).toBeGreaterThan(0);
    expect(service.createRequest).not.toHaveBeenCalled();
  });

  it("400 for a body that is not an object", async () => {
    const { call } = setup();
    expect((await call(null)).status).toBe(400);
    expect((await call([valid])).status).toBe(400);
  });

  it("400 for acts or lengths the settings do not allow", async () => {
    const { call } = setup(async () => {
      throw new AvailabilityInputError({ hours: ["Length must be between 1 and 8 hours"] });
    });
    expect(await call(valid)).toEqual({ status: 400, body: { error: "invalid_request", fieldErrors: { hours: ["Length must be between 1 and 8 hours"] } } });
  });

  it("409 slot_taken", async () => {
    const { call } = setup(async () => ({ kind: "slot_taken" }));
    expect(await call(valid)).toEqual({ status: 409, body: { error: "slot_taken" } });
  });

  it("201 with the first booking's code for a repeated request", async () => {
    const { call } = setup(async () => ({ kind: "duplicate", code: "FIRSTCODE2", statusUrl: "/en/booking/FIRSTCODE2" }));
    expect(await call(valid)).toEqual({ status: 201, body: { code: "FIRSTCODE2", statusUrl: "/en/booking/FIRSTCODE2" } });
  });

  it("503 when the calendar or database cannot be read, and logs no personal data", async () => {
    const calendarDown = setup(async () => {
      throw new CalendarError("No permission (calendar artist@example.com)", "permission", "artist@example.com");
    });
    expect(await calendarDown.call(valid)).toEqual({ status: 503, body: { error: "booking_unavailable" } });
    expect(calendarDown.logs).toEqual(["bookings: calendar unavailable (permission)"]);

    const dbDown = setup(async () => {
      throw new Error("Could not insert the booking: ana@example.com");
    });
    expect((await dbDown.call(valid)).status).toBe(503);
    expect(dbDown.logs.join()).not.toContain("ana@example.com");
  });
});
