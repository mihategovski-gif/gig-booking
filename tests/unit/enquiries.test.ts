// Enquiries (plan sections 8.1, 10, 14 and 23): the request schema, the checks
// that need settings, the API handlers (honeypot, rate limit, validation,
// status codes) and the two emails.
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AvailabilityConfig } from "@/lib/availability-service";
import { enquiryReceivedEmail, newEnquiryArtistEmail } from "@/lib/email-templates";
import { enquiryFieldErrors, type Enquiry, type EnquiryService } from "@/lib/enquiries";
import { handleCreateEnquiry, handleEnquiryStatus } from "@/lib/enquiries-api";
import { enquiryRequestSchema, invalidEnquiryFields } from "@/lib/enquiry-request";
import { createRateLimiter, ENQUIRY_RATE_LIMIT } from "@/lib/rate-limit";

const ACTS = [
  { id: "piano", nameMk: "Пијано", nameEn: "Piano", descriptionMk: "", descriptionEn: "", setupMin: 30, teardownMin: 15, isActive: true, sortOrder: 1 },
  { id: "sax", nameMk: "Саксофон", nameEn: "Sax", descriptionMk: "", descriptionEn: "", setupMin: 10, teardownMin: 10, isActive: false, sortOrder: 3 },
];
const CTX = { appUrl: "https://booking.example.test", zone: "Europe/Skopje", acts: ACTS };
const NOW = DateTime.fromISO("2027-06-01T22:30:00Z", { zone: "utc" }); // 2 June, 00:30 in Skopje

const CONFIG: AvailabilityConfig = {
  settings: {
    timezone: "Europe/Skopje",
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
    blockingCalendarIds: [],
    gigsCalendarId: "gigs@group.calendar.google.com",
    socialLinks: {},
    serviceArea: "",
    clientChangeDays: 3,
    contactEmail: null,
    contactPhone: null,
  },
  bookableHours: [],
  acts: ACTS,
};

const BODY = {
  desiredDate: "2027-06-12",
  acts: ["piano"],
  hours: 4,
  preferredStart: "20:00",
  clientName: "Ana Petrovska",
  email: "ana@example.com",
  phone: "+389 70 123 456",
  message: "Is the 12th really full? <b>Any</b> time works.",
  locale: "en",
  consent: true,
  website: "",
};

const ENQUIRY: Enquiry = {
  id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
  status: "new",
  desiredDate: "2027-06-12",
  preferredStart: "20:00",
  hours: 4.5,
  actIds: ["piano"],
  clientName: "Ana <Petrovska>",
  email: "ana@example.com",
  phone: null,
  message: "Line one\n<script>alert(1)</script>",
  locale: "en",
  bookingId: null,
  bookingCode: null,
  createdAt: NOW,
};

describe("enquiryRequestSchema", () => {
  it("accepts the documented body; acts, hours, preferred start, phone and message are optional", () => {
    expect(enquiryRequestSchema.safeParse(BODY).success).toBe(true);
    const minimal = enquiryRequestSchema.parse({ desiredDate: "2027-06-12", clientName: "Ana", email: "ana@example.com", locale: "mk", consent: true });
    expect(minimal).toMatchObject({ acts: [], hours: null, preferredStart: null, phone: null, message: null });
    const empty = enquiryRequestSchema.parse({ ...BODY, preferredStart: "", phone: "  ", message: "" });
    expect(empty).toMatchObject({ preferredStart: null, phone: null, message: null });
  });

  it("refuses a missing name, a bad email, no consent, a bad date or time, a too-short phone", () => {
    const bad = (patch: Record<string, unknown>) => {
      const r = enquiryRequestSchema.safeParse({ ...BODY, ...patch });
      expect(r.success).toBe(false);
      return r.success ? [] : invalidEnquiryFields(z.flattenError(r.error).fieldErrors);
    };
    expect(bad({ clientName: " " })).toEqual(["clientName"]);
    expect(bad({ email: "ana@" })).toEqual(["email"]);
    expect(bad({ consent: false })).toEqual(["consent"]);
    expect(bad({ desiredDate: "12.06.2027" })).toEqual(["desiredDate"]);
    expect(bad({ preferredStart: "25:00" })).toEqual(["preferredStart"]);
    expect(bad({ phone: "123" })).toEqual(["phone"]);
    expect(bad({ message: "x".repeat(2001) })).toEqual(["message"]);
    expect(bad({ acts: ["piano", "piano"] })).toEqual(["acts"]);
  });
});

describe("enquiryFieldErrors (checks that need the settings)", () => {
  const check = (patch: Partial<{ desiredDate: string; acts: string[]; hours: number | null }>) =>
    enquiryFieldErrors({ desiredDate: "2027-06-12", acts: ["piano"], hours: 4, ...patch }, CONFIG, NOW);

  it("allows any date from today (artist's timezone) to the end of the booking horizon", () => {
    expect(check({})).toEqual({});
    expect(check({ desiredDate: "2027-06-02" })).toEqual({}); // today in Skopje, still 1 June in UTC
    expect(check({ desiredDate: "2027-06-01" }).desiredDate).toBeTruthy(); // yesterday in Skopje
    expect(check({ desiredDate: "2028-11-23" })).toEqual({}); // today + 540 days
    expect(check({ desiredDate: "2028-11-24" }).desiredDate).toBeTruthy();
    expect(check({ desiredDate: "2027-02-30" }).desiredDate).toBeTruthy();
  });

  it("allows only offered acts and offered lengths; both may be left out", () => {
    expect(check({ acts: [] })).toEqual({});
    expect(check({ acts: ["piano"] })).toEqual({});
    expect(check({ acts: ["dj"] }).acts).toBeTruthy(); // removed in the piano-only scope change
    expect(check({ acts: ["sax"] }).acts).toBeTruthy(); // exists but switched off
    expect(check({ acts: ["harp"] }).acts).toBeTruthy();
    expect(check({ hours: null })).toEqual({});
    expect(check({ hours: 1.5 })).toEqual({});
    expect(check({ hours: 1.25 }).hours).toBeTruthy();
    expect(check({ hours: 9 }).hours).toBeTruthy();
  });
});

describe("handleCreateEnquiry", () => {
  function service() {
    const calls: unknown[] = [];
    const svc: Pick<EnquiryService, "create"> = {
      async create(req) {
        calls.push(req);
        return { ok: true, enquiry: ENQUIRY };
      },
    };
    return { svc, calls };
  }

  it("stores a valid enquiry: 201 { ok: true }", async () => {
    const { svc, calls } = service();
    const res = await handleCreateEnquiry({ body: BODY, ip: "203.0.113.1" }, { getService: () => svc, limiter: createRateLimiter(ENQUIRY_RATE_LIMIT) });
    expect(res).toEqual({ status: 201, body: { ok: true } });
    expect(calls).toHaveLength(1);
  });

  it("honeypot: a filled `website` gets the same 201 and nothing is stored or counted", async () => {
    const { svc, calls } = service();
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) {
      const res = await handleCreateEnquiry({ body: { ...BODY, website: "http://spam" }, ip: "203.0.113.2" }, { getService: () => svc, limiter });
      expect(res).toEqual({ status: 201, body: { ok: true } });
    }
    expect(calls).toHaveLength(0);
    expect(limiter.hit("203.0.113.2")).toBe(true); // the honeypot hits were not counted
  });

  it("the enquiry rate limit triggers: 5 per IP per hour, then 429; other IPs are unaffected", async () => {
    const { svc, calls } = service();
    let now = 0;
    const limiter = createRateLimiter({ ...ENQUIRY_RATE_LIMIT, now: () => now });
    const send = (ip: string) => handleCreateEnquiry({ body: BODY, ip }, { getService: () => svc, limiter });
    expect(ENQUIRY_RATE_LIMIT).toEqual({ limit: 5, windowMs: 3_600_000 });
    for (let i = 0; i < 5; i++) expect((await send("203.0.113.3")).status).toBe(201);
    expect(await send("203.0.113.3")).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect((await send("203.0.113.4")).status).toBe(201);
    expect(calls).toHaveLength(6);
    now = 3_600_001;
    expect((await send("203.0.113.3")).status).toBe(201);
  });

  it("400 with field errors for an invalid body, or for what the settings refuse", async () => {
    const { svc } = service();
    const limiter = createRateLimiter(ENQUIRY_RATE_LIMIT);
    const res = await handleCreateEnquiry({ body: { ...BODY, email: "x", consent: false }, ip: "a" }, { getService: () => svc, limiter });
    expect(res.status).toBe(400);
    expect(Object.keys((res.body as { fieldErrors: object }).fieldErrors).sort()).toEqual(["consent", "email"]);
    expect((await handleCreateEnquiry({ body: null, ip: "a" }, { getService: () => svc, limiter })).status).toBe(400);
    expect((await handleCreateEnquiry({ body: [BODY], ip: "a" }, { getService: () => svc, limiter })).status).toBe(400);

    const refusing: Pick<EnquiryService, "create"> = { create: async () => ({ ok: false, fieldErrors: { desiredDate: ["Must be today or later"] } }) };
    const r2 = await handleCreateEnquiry({ body: BODY, ip: "b" }, { getService: () => refusing, limiter });
    expect(r2).toEqual({ status: 400, body: { error: "invalid_request", fieldErrors: { desiredDate: ["Must be today or later"] } } });
  });
});

describe("handleEnquiryStatus", () => {
  const svc: Pick<EnquiryService, "setStatus"> = {
    async setStatus(id, status) {
      return id === ENQUIRY.id ? { ok: true, enquiry: { ...ENQUIRY, status } } : { ok: false, status: 404, error: "not_found" };
    },
  };

  it("sets answered or closed; anything else is 400; unknown ids are 404", async () => {
    const res = await handleEnquiryStatus(ENQUIRY.id, { status: "closed" }, svc);
    expect(res.status).toBe(200);
    expect((res.body as { enquiry: { status: string } }).enquiry.status).toBe("closed");
    expect((await handleEnquiryStatus(ENQUIRY.id, { status: "new" }, svc)).status).toBe(400);
    expect((await handleEnquiryStatus(ENQUIRY.id, null, svc)).status).toBe(400);
    expect((await handleEnquiryStatus("not-a-uuid", { status: "answered" }, svc)).status).toBe(404);
    expect((await handleEnquiryStatus("00000000-0000-4000-8000-000000000000", { status: "answered" }, svc)).status).toBe(404);
  });
});

describe("enquiry emails", () => {
  it("client: says plainly it is a question, not a booking, in the client's language; no status link", () => {
    const mail = enquiryReceivedEmail(ENQUIRY, CTX);
    expect(mail.subject).toBe("Your question about Saturday, 12 June 2027");
    expect(mail.text).toContain("This is a question, not a booking: nothing is reserved and no time is held for you.");
    expect(mail.text).toContain("The artist will reply to you directly by email or phone.");
    expect(mail.text).toContain("Act: Piano");
    expect(mail.text).toContain("Length: 4.5 h");
    expect(mail.text).toContain("Preferred start: 20:00");
    expect(mail.text).not.toContain("/booking/");
    // Escaped in HTML.
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.html).toContain("Ana &lt;Petrovska&gt;");

    const mk = enquiryReceivedEmail({ ...ENQUIRY, locale: "mk", hours: null, preferredStart: null, actIds: [] }, CTX);
    expect(mk.subject).toBe("Вашето прашање за сабота, 12 јуни 2027");
    expect(mk.text).toContain("Ова е прашање, а не резервација");
    expect(mk.text).toContain("Траење: не е наведено");
  });

  it("artist: in Macedonian, with contact details and a link to admin Enquiries", () => {
    const mail = newEnquiryArtistEmail(ENQUIRY, CTX);
    expect(mail.subject).toBe("Ново прашање за сабота, 12 јуни 2027: Ana <Petrovska>");
    expect(mail.text).toContain("Ова е прашање, а не барање за резервација");
    expect(mail.text).toContain("Е-пошта: ana@example.com");
    expect(mail.text).toContain("Телефон: не е наведено");
    expect(mail.text).toContain("Јазик: англиски");
    expect(mail.text).toContain(`https://booking.example.test/admin/enquiries#enquiry-${ENQUIRY.id}`);
    expect(mail.html).not.toContain("<script>");
  });
});
