// Admin API input checks, settings validation, the calendar banner and the
// new client emails. No database: services are fakes.
import { DateTime } from "luxon";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CalendarBanner } from "@/components/admin/calendar-banner";
import { handleBookingAction, handleListBookings, handlePutSettings } from "@/lib/admin-api";
import type { AdminActionResult, AdminBooking } from "@/lib/admin-bookings";
import { adminSettingsSchema, socialLinksRecord, toSettingsForm, updateSettingsArgs, type AdminSettings } from "@/lib/admin-settings";
import { bookingView, formatDuration, splitGigs, splitRequests } from "@/lib/admin-view";
import { bookingCancelledEmail, timeChangedEmail } from "@/lib/email-templates";
import { outboxFile } from "@/lib/email";

const ID = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const ZONE = "Europe/Skopje";
const ACTS = [
  { id: "dj", nameMk: "Диџеј", nameEn: "DJ", descriptionMk: "", descriptionEn: "", setupMin: 90, teardownMin: 60, isActive: true, sortOrder: 1 },
  { id: "piano", nameMk: "Пијано", nameEn: "Piano", descriptionMk: "", descriptionEn: "", setupMin: 30, teardownMin: 15, isActive: true, sortOrder: 2 },
];
const NOW = DateTime.fromISO("2027-06-01T10:00:00Z", { zone: "utc" });

function booking(overrides: Partial<AdminBooking> = {}): AdminBooking {
  const start = DateTime.fromISO("2027-06-12T18:00:00Z", { zone: "utc" });
  return {
    id: ID,
    code: "K7M2Q9XWTA",
    status: "pending",
    source: "web",
    locale: "en",
    actIds: ["dj", "piano"],
    start,
    end: start.plus({ hours: 4 }),
    blockRange: { start: start.minus({ minutes: 90 }), end: start.plus({ hours: 5 }) },
    expiresAt: NOW.plus({ hours: 53, minutes: 20 }),
    createdAt: NOW.minus({ hours: 2 }),
    decidedAt: null,
    eventType: "Wedding",
    venueName: "Lake Hotel",
    venueAddress: "Quay 1",
    clientName: "Ana <b>Petrovska</b>",
    email: "ana@example.com",
    phone: "070 123 456",
    guests: 120,
    notes: null,
    artistMessage: null,
    googleEventId: "evt1",
    calendarSyncFailed: false,
    calendarMismatch: null,
    ...overrides,
  };
}

function settings(): AdminSettings {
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
      blockingCalendarIds: ["artist@gmail.com"],
      gigsCalendarId: "gigs@group.calendar.google.com",
      socialLinks: { Instagram: "https://instagram.com/a" },
      serviceArea: "Skopje",
    },
    bookableHours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "10:00:00", closesAt: "02:00:00", isClosed: false })),
    acts: ACTS,
  };
}

describe("booking action routes: input", () => {
  const calls: string[] = [];
  const ok = async (): Promise<AdminActionResult> => ({ ok: true, booking: booking() });
  const service = {
    accept: async (_id: string, input: unknown) => (calls.push(`accept ${JSON.stringify(input)}`), ok()),
    decline: async (_id: string, input: unknown) => (calls.push(`decline ${JSON.stringify(input)}`), ok()),
    cancel: async (_id: string, input: unknown) => (calls.push(`cancel ${JSON.stringify(input)}`), ok()),
    changeTime: async (_id: string, input: unknown) => (calls.push(`change ${JSON.stringify(input)}`), ok()),
  };

  it("404 for an id that is not a UUID, without calling the service", async () => {
    calls.length = 0;
    expect(await handleBookingAction("accept", "K7M2Q9XWTA", {}, service)).toEqual({ status: 404, body: { error: "not_found" } });
    expect(calls).toEqual([]);
  });

  it("400 with field errors for bad bodies", async () => {
    calls.length = 0;
    const long = "x".repeat(1001);
    for (const [action, body] of [
      ["accept", { force: "yes" }],
      ["accept", { message: long }],
      ["decline", { message: 5 }],
      ["change-time", { start: "tomorrow", hours: 2 }],
      ["change-time", { start: "2027-06-12T18:00:00Z", hours: 0 }],
      ["change-time", { start: "2027-06-12T18:00:00Z", hours: 25 }],
      ["change-time", { start: "2027-06-12T18:00:00Z" }],
    ] as const) {
      const r = await handleBookingAction(action, ID, body, service);
      expect(r.status, `${action} ${JSON.stringify(body)}`).toBe(400);
      expect((r.body as { error: string }).error).toBe("invalid_request");
    }
    expect(calls).toEqual([]);
  });

  it("passes valid input on and returns the booking; errors keep their status and fields", async () => {
    const r = await handleBookingAction("accept", ID, { message: "Hi", force: true }, service);
    expect(r.status).toBe(200);
    expect((r.body as { booking: { code: string; start: string } }).booking).toMatchObject({ code: "K7M2Q9XWTA", start: "2027-06-12T18:00:00Z" });
    expect(await handleBookingAction("accept", ID, null, service)).toMatchObject({ status: 200 });

    const conflict = {
      ...service,
      accept: async (): Promise<AdminActionResult> => ({ ok: false, status: 409, error: "calendar_conflict", conflicts: [{ start: "a", end: "b" }] }),
    };
    expect(await handleBookingAction("accept", ID, {}, conflict)).toEqual({
      status: 409,
      body: { error: "calendar_conflict", conflicts: [{ start: "a", end: "b" }] },
    });
  });

  it("GET bookings: status filter is checked", async () => {
    const list = { list: async (s?: string[]) => (s?.includes("accepted") ? [booking({ status: "accepted" })] : [booking()]) };
    expect((await handleListBookings(new URLSearchParams("status=pending,accepted"), list)).status).toBe(200);
    expect((await handleListBookings(new URLSearchParams("status=bogus"), list)).status).toBe(400);
    const all = await handleListBookings(new URLSearchParams(), list);
    expect((all.body as { bookings: unknown[] }).bookings).toHaveLength(1);
  });
});

describe("settings validation", () => {
  const form = () => toSettingsForm(settings());

  it("the stored settings round-trip through the form", () => {
    const parsed = adminSettingsSchema.parse(form());
    const args = updateSettingsArgs(parsed);
    expect(args.p_settings).toMatchObject({ timezone: ZONE, min_notice_hours: 48, social_links: { Instagram: "https://instagram.com/a" } });
    expect(args.p_hours[0]).toEqual({ weekday: 1, opens_at: "10:00", closes_at: "02:00", is_closed: false });
    expect(args.p_acts.map((a) => a.id)).toEqual(["dj", "piano"]);
  });

  it("refuses a Gigs calendar that is also a blocking calendar (the site must never write to a blocking calendar)", () => {
    const f = form();
    f.settings.gigsCalendarId = "artist@gmail.com";
    expect(adminSettingsSchema.safeParse(f).success).toBe(false);
  });

  it("refuses bad values", () => {
    const bad: ((f: ReturnType<typeof form>) => void)[] = [
      (f) => (f.settings.timezone = "Mars/Olympus"),
      (f) => (f.settings.maxHours = 0.5),
      (f) => (f.settings.minHours = 1.25),
      (f) => (f.settings.slotStepMin = 20 as 30),
      (f) => (f.settings.blockingCalendarIds = ["not a calendar"]),
      (f) => (f.settings.socialLinks = [{ platform: "Instagram", url: "http://insecure.example" }]),
      (f) => (f.settings.socialLinks = [{ platform: "", url: "https://x.example" }]),
      (f) => (f.bookableHours = f.bookableHours.slice(0, 6)),
      (f) => (f.bookableHours[2].opensAt = "25:00"),
      (f) => f.acts.forEach((a) => (a.isActive = false)),
      (f) => (f.acts[0].setupMin = -5),
    ];
    for (const change of bad) {
      const f = form();
      change(f);
      expect(adminSettingsSchema.safeParse(f).success, change.toString()).toBe(false);
    }
  });

  it("an empty Gigs calendar is stored as not set; social links without a URL are dropped", () => {
    const f = form();
    f.settings.gigsCalendarId = "  ";
    f.settings.socialLinks.push({ platform: "YouTube", url: "" });
    const parsed = adminSettingsSchema.parse(f);
    expect(parsed.settings.gigsCalendarId).toBeNull();
    expect(socialLinksRecord(parsed.settings.socialLinks)).toEqual({ Instagram: "https://instagram.com/a" });
  });

  it("PUT answers 400 with the path of each problem, and saves nothing", async () => {
    let saved = 0;
    const f = form();
    f.bookableHours[3].closesAt = "nope";
    const r = await handlePutSettings(f, { store: { load: async () => settings(), save: async () => void saved++ } });
    expect(r.status).toBe(400);
    expect((r.body as { issues: { path: string }[] }).issues.map((i) => i.path)).toContain("bookableHours.3.closesAt");
    expect(saved).toBe(0);
  });
});

describe("admin display", () => {
  it("time until expiry", () => {
    expect(formatDuration(53 * 3_600_000 + 20 * 60_000)).toBe("2 д 5 ч");
    expect(formatDuration(3 * 3_600_000 + 20 * 60_000)).toBe("3 ч 20 мин");
    expect(formatDuration(45 * 60_000)).toBe("45 мин");
    expect(formatDuration(-5)).toBe("0 мин");
  });

  it("a request card's text, in Macedonian, in the artist's timezone", () => {
    const v = bookingView(booking(), { zone: ZONE, acts: ACTS }, NOW);
    expect(v.timeLabel).toBe("20:00 – 00:00");
    expect(v.actsLabel).toBe("Диџеј + Пијано");
    expect(v.statusLabel).toBe("Чека одговор");
    expect(v.expiryLabel).toBe("истекува за 2 д 5 ч");
    expect(v.localDate).toBe("2027-06-12");
    expect(v.localStart).toBe("20:00");
    expect(v.hours).toBe(4);
    const lapsed = bookingView(booking({ expiresAt: NOW.minus({ minutes: 1 }) }), { zone: ZONE, acts: ACTS }, NOW);
    expect(lapsed.expiryLabel).toBe("рокот помина");
    expect(lapsed.holdLive).toBe(false);
  });

  it("requests: pending first (live by expiry, then lapsed); gigs: upcoming and past", () => {
    const a = booking({ id: "a", expiresAt: NOW.plus({ hours: 5 }) });
    const b = booking({ id: "b", expiresAt: NOW.plus({ hours: 1 }) });
    const c = booking({ id: "c", expiresAt: NOW.minus({ hours: 1 }) });
    const d = booking({ id: "d", status: "declined" });
    const old = booking({ id: "e", status: "declined", createdAt: NOW.minus({ days: 61 }) });
    const r = splitRequests([a, c, d, b, old], NOW);
    expect(r.pending.map((x) => x.id)).toEqual(["b", "a", "c"]);
    expect(r.others.map((x) => x.id)).toEqual(["d"]);

    const past = booking({ id: "p", status: "accepted", start: NOW.minus({ days: 3 }), end: NOW.minus({ days: 3 }).plus({ hours: 2 }) });
    const next = booking({ id: "n", status: "accepted", calendarSyncFailed: true });
    const g = splitGigs([past, next, a], NOW);
    expect(g.upcoming.map((x) => x.id)).toEqual(["n"]);
    expect(g.past.map((x) => x.id)).toEqual(["p"]);
    expect(g.syncFailed.map((x) => x.id)).toEqual(["n"]);
  });
});

describe("calendar access lost banner", () => {
  const s = settings().settings;

  it("shows nothing while the calendars can be read", () => {
    const html = renderToStaticMarkup(
      createElement(CalendarBanner, {
        status: { failureKind: null, calendarId: null, failingSince: null, lastFailureAt: null },
        settings: s,
        serviceAccountEmail: "sa@x.iam.gserviceaccount.com",
      }),
    );
    expect(html).toBe("");
  });

  it("names the calendar, the cause and how to share it again", () => {
    const html = renderToStaticMarkup(
      createElement(CalendarBanner, {
        status: { failureKind: "not_found", calendarId: "artist@gmail.com", failingSince: NOW, lastFailureAt: NOW },
        settings: s,
        serviceAccountEmail: "sa@x.iam.gserviceaccount.com",
      }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("artist@gmail.com");
    expect(html).toContain("не постои или повеќе не е споделен");
    expect(html).toContain("sa@x.iam.gserviceaccount.com");
    expect(html).toContain("See only free/busy (hide details)");
  });
});

describe("client emails for admin actions", () => {
  const ctx = { appUrl: "https://site.test", zone: ZONE, acts: ACTS };

  it("time changed: old and new time, in the client's language", () => {
    const b = booking({ locale: "mk", start: DateTime.fromISO("2027-06-12T14:00:00Z"), end: DateTime.fromISO("2027-06-12T16:30:00Z") });
    const mail = timeChangedEmail(b, ctx, { start: DateTime.fromISO("2027-06-12T18:00:00Z"), end: DateTime.fromISO("2027-06-12T22:00:00Z") });
    expect(mail.subject).toMatch(/^Ново време за вашата резервација · /);
    expect(mail.text).toMatch(/Претходно време: .*20:00 – 00:00/);
    expect(mail.text).toMatch(/Ново време: .*16:00 – 18:30/);
    expect(mail.text).toContain("https://site.test/mk/booking/K7M2Q9XWTA");
  });

  it("escapes what clients and the artist typed in the HTML version; no message block without a message", () => {
    const mail = bookingCancelledEmail(booking(), ctx, "<script>alert(1)</script>");
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.html).toContain("Ana &lt;b&gt;Petrovska&lt;/b&gt;");
    expect(bookingCancelledEmail(booking(), ctx, "   ").text).not.toContain("Message from the artist");
  });
});

describe("test email outbox", () => {
  it("is used only outside production builds", () => {
    expect(outboxFile({ EMAIL_OUTBOX_FILE: "/tmp/outbox.jsonl", NODE_ENV: "development" })).toBe("/tmp/outbox.jsonl");
    expect(outboxFile({ EMAIL_OUTBOX_FILE: "/tmp/outbox.jsonl", NODE_ENV: "production" })).toBeNull();
    expect(outboxFile({ NODE_ENV: "development" })).toBeNull();
  });
});
