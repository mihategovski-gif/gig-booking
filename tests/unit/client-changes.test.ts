// Client cancel and reschedule (plan section 24): the deadline rules (pure),
// the API handlers with a fake service, and the emails.
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import {
  CHANGE_TOKEN,
  clientOptions,
  earliestNewDate,
  hashChangeToken,
  lastChangeDate,
  newChangeToken,
  type ClientChangeService,
  type ClientView,
} from "@/lib/client-changes";
import { handleChangeLink, handleClientAction, handleClientView, handleRescheduleAvailability } from "@/lib/client-changes-api";
import {
  bookingCancelledEmail,
  changeLinkEmail,
  clientCancelledArtistEmail,
  clientMovedArtistEmail,
  newRequestArtistEmail,
  requestReceivedEmail,
  timeChangedEmail,
  type BookingSummary,
  type TemplateContext,
} from "@/lib/email-templates";
import { createRateLimiter } from "@/lib/rate-limit";

const ZONE = "Europe/Skopje";
const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const settings = { timezone: ZONE, clientChangeDays: 3 };

describe("the deadline (rules 1 and 2, edge cases 19 and 24)", () => {
  it("the last day is the gig's local start date minus the days; a gig after midnight counts by its start date", () => {
    expect(lastChangeDate(local("2027-01-20", "20:00"), ZONE, 3)).toBe("2027-01-17");
    expect(lastChangeDate(local("2027-01-20", "23:30"), ZONE, 3)).toBe("2027-01-17");
    expect(lastChangeDate(local("2027-01-21", "01:00"), ZONE, 3)).toBe("2027-01-18");
    // 22:30 UTC on the 19th is already the 20th in Skopje.
    expect(lastChangeDate(DateTime.fromISO("2027-01-19T23:30:00Z", { zone: "utc" }), ZONE, 3)).toBe("2027-01-17");
    expect(lastChangeDate(local("2027-01-20", "20:00"), ZONE, 0)).toBe("2027-01-20");
  });

  it("the earliest new date is today plus the days, in local time", () => {
    expect(earliestNewDate(local("2027-01-10", "00:05"), ZONE, 3)).toBe("2027-01-13");
    expect(earliestNewDate(local("2027-01-10", "23:55"), ZONE, 3)).toBe("2027-01-13");
  });

  const accepted = (start: DateTime, email: string | null = "ana@example.com") => ({
    status: "accepted" as const,
    start,
    expiresAt: start.minus({ days: 10 }),
    email,
  });

  it("an accepted gig on 20 January can be changed all day on the 17th and not from midnight on the 18th", () => {
    const gig = accepted(local("2027-01-20", "20:00"));
    expect(clientOptions(gig, local("2027-01-17", "23:59"), settings)).toEqual({
      canCancel: true,
      canWithdraw: false,
      canReschedule: true,
      lastChangeDate: "2027-01-17",
    });
    expect(clientOptions(gig, local("2027-01-18", "00:00"), settings)).toEqual({
      canCancel: false,
      canWithdraw: false,
      canReschedule: false,
      lastChangeDate: "2027-01-17",
    });
  });

  it("whole local days across the spring clock change (2027-03-28) and the autumn one (2027-10-31)", () => {
    const spring = accepted(local("2027-03-31", "20:00"));
    expect(clientOptions(spring, local("2027-03-28", "23:59"), settings).canCancel).toBe(true);
    expect(clientOptions(spring, local("2027-03-29", "00:00"), settings).canCancel).toBe(false);
    const autumn = accepted(local("2027-11-03", "20:00"));
    expect(clientOptions(autumn, local("2027-10-31", "23:59"), settings).canCancel).toBe(true);
    expect(clientOptions(autumn, local("2027-11-01", "00:00"), settings).canCancel).toBe(false);
  });

  it("with 0 days, changes are possible until the gig starts", () => {
    const gig = accepted(local("2027-01-20", "20:00"));
    const zero = { timezone: ZONE, clientChangeDays: 0 };
    expect(clientOptions(gig, local("2027-01-20", "19:59"), zero).canCancel).toBe(true);
    expect(clientOptions(gig, local("2027-01-20", "20:00"), zero).canCancel).toBe(false);
  });

  it("a live pending request can only be withdrawn; nothing else can be changed online (edge case 25)", () => {
    const now = local("2027-01-10", "12:00");
    const start = local("2027-01-20", "20:00");
    expect(clientOptions({ status: "pending", start, expiresAt: now.plus({ hours: 1 }), email: "a@b.c" }, now, settings)).toEqual({
      canCancel: false,
      canWithdraw: true,
      canReschedule: false,
      lastChangeDate: null,
    });
    const none = { canCancel: false, canWithdraw: false, canReschedule: false, lastChangeDate: null };
    expect(clientOptions({ status: "pending", start, expiresAt: now, email: "a@b.c" }, now, settings)).toEqual(none);
    for (const status of ["declined", "cancelled", "expired"] as const) {
      expect(clientOptions({ status, start, expiresAt: now.plus({ days: 1 }), email: "a@b.c" }, now, settings)).toEqual(none);
    }
    expect(clientOptions(accepted(start, null), now, settings)).toMatchObject({ canCancel: false, canReschedule: false });
    expect(clientOptions(accepted(local("2027-01-09", "20:00")), now, settings)).toEqual(none);
  });

  it("change tokens are 43 base64url characters; only their SHA-256 hash is stored", () => {
    const a = newChangeToken();
    const b = newChangeToken();
    expect(a).toMatch(CHANGE_TOKEN);
    expect(a).not.toBe(b);
    expect(hashChangeToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashChangeToken(a)).toBe(hashChangeToken(a));
  });
});

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

const CODE = "K7M2Q9XWTA";
const TOKEN = "a".repeat(43);

function fakeService(overrides: Partial<ClientChangeService> = {}) {
  const calls: string[] = [];
  const view: ClientView = {
    ok: true,
    booking: {
      code: CODE,
      status: "accepted",
      actIds: ["piano"],
      start: local("2027-01-20", "20:00"),
      end: local("2027-01-20", "22:00"),
      eventType: "Wedding",
      venueName: "Lake Hotel",
      email: "ana@example.com",
      artistMessage: null,
      locale: "en",
      cancelledBy: null,
      answerBy: null,
    },
    options: { canCancel: true, canWithdraw: false, canReschedule: true, lastChangeDate: "2027-01-17" },
    earliestDate: "2027-01-13",
    lastDate: "2028-07-01",
    hours: 2,
    timezone: ZONE,
  };
  const service = {
    async sendLink(code: string) {
      calls.push(`link ${code}`);
    },
    async view(code: string, token: string) {
      calls.push(`view ${code} ${token.length}`);
      return view;
    },
    async availability(code: string, _token: string, q: { month: string } | { date: string }) {
      calls.push(`availability ${code} ${JSON.stringify(q)}`);
      return { ok: true as const, body: { month: "2027-01", dates: { "2027-01-20": true } } };
    },
    async cancel(code: string, _token: string, reason: string | null | undefined) {
      calls.push(`cancel ${code} ${reason}`);
      return view;
    },
    async reschedule(code: string, _token: string, start: string) {
      calls.push(`reschedule ${code} ${start}`);
      return { ok: false as const, status: 409 as const, error: "slot_taken" as const };
    },
    ...overrides,
  } as ClientChangeService;
  return { service, calls };
}

describe("POST /api/bookings/[code]/manage-link", () => {
  it("always answers 200 { ok: true }: valid, unknown and malformed codes, and when limited", async () => {
    const { service, calls } = fakeService();
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });
    const deps = { getService: () => service, limiter };
    for (const code of [CODE, "k7m2q9xwta", "not a code", CODE]) {
      expect(await handleChangeLink({ code, ip: "192.0.2.1" }, deps)).toEqual({ status: 200, body: { ok: true } });
    }
    // Two links asked for within the limit; the malformed code never reaches the service; the fourth is limited.
    expect(calls).toEqual([`link ${CODE}`, `link ${CODE}`]);
  });

  it("503 when the database cannot be read, so the page can say to try again", async () => {
    const { service } = fakeService({
      sendLink: async () => {
        throw new Error("db down");
      },
    });
    const logs: string[] = [];
    const r = await handleChangeLink({ code: CODE, ip: "x" }, { getService: () => service, limiter: createRateLimiter({ limit: 5, windowMs: 1 }), log: (l) => logs.push(l) });
    expect(r.status).toBe(503);
    expect(logs).toEqual(["client change: change link failed (Error)"]);
  });
});

describe("GET manage and reschedule-availability", () => {
  it("a missing or malformed token is 401 without asking the service", async () => {
    const { service, calls } = fakeService();
    expect(await handleClientView({ code: CODE, token: null }, { getService: () => service })).toEqual({ status: 401, body: { error: "invalid_link" } });
    expect(await handleClientView({ code: CODE, token: "short" }, { getService: () => service })).toEqual({ status: 401, body: { error: "invalid_link" } });
    expect(await handleClientView({ code: "../x", token: TOKEN }, { getService: () => service })).toEqual({ status: 401, body: { error: "invalid_link" } });
    expect(calls).toEqual([]);
  });

  it("the view is the public summary plus the options; never the client's phone or address", async () => {
    const { service } = fakeService();
    const r = await handleClientView({ code: CODE, token: TOKEN }, { getService: () => service });
    expect(r.status).toBe(200);
    const body = r.body as Record<string, Record<string, unknown>>;
    expect(Object.keys(body.booking).sort()).toEqual(
      ["acts", "answerBy", "artistMessage", "cancelledBy", "code", "email", "end", "eventType", "start", "status", "venueName", "withdrawn"].sort(),
    );
    expect(body.options).toEqual({ canCancel: true, canWithdraw: false, canReschedule: true, lastChangeDate: "2027-01-17" });
  });

  it("availability needs exactly one of month or date, and passes it on", async () => {
    const { service, calls } = fakeService();
    const get = (q: string) => handleRescheduleAvailability({ code: CODE, params: new URLSearchParams(q) }, { getService: () => service });
    expect((await get(`token=${TOKEN}`)).status).toBe(400);
    expect((await get(`token=${TOKEN}&month=2027-01&date=2027-01-20`)).status).toBe(400);
    expect((await get(`token=${TOKEN}&date=2027-02-30`)).status).toBe(400);
    expect((await get("month=2027-01")).status).toBe(401);
    expect(await get(`token=${TOKEN}&month=2027-01`)).toEqual({ status: 200, body: { month: "2027-01", dates: { "2027-01-20": true } } });
    expect(calls).toEqual([`availability ${CODE} {"month":"2027-01"}`]);
  });
});

describe("POST cancel and reschedule", () => {
  it("rate limited per IP, token checked first, input validated, service errors keep their status", async () => {
    const { service, calls } = fakeService();
    const limiter = createRateLimiter({ limit: 4, windowMs: 60_000 });
    const deps = { getService: () => service, limiter };
    const post = (action: "cancel" | "reschedule", body: unknown) => handleClientAction(action, { code: CODE, body, ip: "192.0.2.9" }, deps);

    expect(await post("cancel", { reason: "x" })).toEqual({ status: 401, body: { error: "invalid_link" } });
    expect((await post("cancel", { token: TOKEN, reason: "x".repeat(501) })).status).toBe(400);
    expect((await post("reschedule", { token: TOKEN, start: "tomorrow" })).status).toBe(400);
    expect(await post("reschedule", { token: TOKEN, start: "2027-01-21T18:00:00Z" })).toEqual({ status: 409, body: { error: "slot_taken" } });
    expect(await post("cancel", { token: TOKEN })).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect(calls).toEqual([`reschedule ${CODE} 2027-01-21T18:00:00Z`]);
  });

  it("a successful cancel answers the new state", async () => {
    const { service, calls } = fakeService();
    const r = await handleClientAction("cancel", { code: CODE, body: { token: TOKEN, reason: "Moved abroad" }, ip: "x" }, { getService: () => service, limiter: createRateLimiter({ limit: 9, windowMs: 1 }) });
    expect(r.status).toBe(200);
    expect(calls).toEqual([`cancel ${CODE} Moved abroad`]);
  });
});

// ---------------------------------------------------------------------------
// Emails
// ---------------------------------------------------------------------------

const ACTS = [{ id: "piano", nameMk: "Пијано", nameEn: "Piano" }];
const summary: BookingSummary = {
  code: CODE,
  locale: "en",
  actIds: ["piano"],
  start: local("2027-01-20", "20:00"),
  end: local("2027-01-20", "22:00"),
  eventType: "Wedding",
  venueName: "Lake Hotel",
  venueAddress: "Quay 1",
  clientName: "Ana <b>Petrovska</b>",
  email: "ana@example.com",
  phone: "070 123 456",
  guests: 80,
  notes: null,
  expiresAt: local("2027-01-10", "12:00"),
};
const ctx: TemplateContext = { appUrl: "https://booking.example.test", zone: ZONE, acts: ACTS };
const withContact: TemplateContext = { ...ctx, contact: { email: "hello@example.org", phone: "+389 70 000 111" } };

describe("emails (plan sections 10 and 24)", () => {
  it("the change link: the button, how long it works, what to do if it was not you; names escaped", () => {
    const url = `https://booking.example.test/en/booking/${CODE}/manage?token=${TOKEN}`;
    const mail = changeLinkEmail(summary, ctx, { url, validUntil: local("2027-01-10", "13:00") });
    expect(mail.subject).toBe("Your link to change the booking · Wednesday, 20 January 2027");
    expect(mail.text).toContain(`Cancel or change the booking:\n${url}`);
    expect(mail.text).toContain("The link works once, for 60 minutes (until 13:00).");
    expect(mail.text).toContain("If you did not ask for this, ignore this email.");
    expect(mail.html).toContain("Ana &lt;b&gt;Petrovska&lt;/b&gt;");
    expect(mail.replyTo).toBeUndefined();
  });

  it("client emails list the contact details and reply to the contact email; without them nothing is added", () => {
    const mail = requestReceivedEmail(summary, withContact);
    expect(mail.replyTo).toBe("hello@example.org");
    expect(mail.text).toContain("Contact email: hello@example.org\nContact phone: +389 70 000 111\n\n[ARTIST NAME]");
    const plain = requestReceivedEmail(summary, ctx);
    expect(plain.replyTo).toBeUndefined();
    expect(plain.text).not.toContain("Contact email");
    const phoneOnly = requestReceivedEmail(summary, { ...ctx, contact: { email: null, phone: "+389 70 000 111" } });
    expect(phoneOnly.replyTo).toBeUndefined();
    expect(phoneOnly.text).toContain("Contact phone: +389 70 000 111");
    // The artist's emails never get a Reply-To or the contact block.
    const artist = newRequestArtistEmail(summary, withContact);
    expect(artist.replyTo).toBeUndefined();
    expect(artist.text).not.toContain("hello@example.org");
  });

  it("cancelled: the artist's wording, or 'as you asked' when the client cancelled or withdrew", () => {
    expect(bookingCancelledEmail(summary, ctx, null).text).toContain("The artist has cancelled the booking below.");
    const byClient = bookingCancelledEmail(summary, ctx, null, { byClient: true });
    expect(byClient.subject).toBe("Your booking is cancelled · Wednesday, 20 January 2027");
    expect(byClient.text).toContain("As you asked, the booking below is cancelled.");
    const withdrawn = bookingCancelledEmail({ ...summary, locale: "mk" }, ctx, null, { byClient: true, withdrawn: true });
    expect(withdrawn.subject).toMatch(/^Вашето барање е повлечено · /);
  });

  it("time changed by the client: 'as you asked' and the last day for further changes", () => {
    const previous = { start: local("2027-01-20", "20:00"), end: local("2027-01-20", "22:00") };
    const moved = { ...summary, start: local("2027-01-22", "19:00"), end: local("2027-01-22", "21:00") };
    const mail = timeChangedEmail(moved, ctx, previous, { byClient: true, lastChangeDate: "2027-01-19" });
    expect(mail.text).toContain("As you asked, your booking has moved to a new time.");
    expect(mail.text).toContain("You can cancel or change it online until Tuesday, 19 January 2027.");
    expect(mail.text).toContain("Previous time: Wednesday, 20 January 2027, 20:00 – 22:00");
    const byArtist = timeChangedEmail(moved, ctx, previous);
    expect(byArtist.text).toContain("The time of your booking has changed.");
    expect(byArtist.text).not.toContain("online until");
  });

  it("the artist's emails are in Macedonian, with the reason, the old and new time and the admin link", () => {
    const cancelled = clientCancelledArtistEmail(summary, ctx, { withdrawn: false, reason: "Moved abroad" });
    expect(cancelled.subject).toMatch(/^Клиентот откажа: .+ · Ana <b>Petrovska<\/b>$/);
    expect(cancelled.text).toContain("Причина од клиентот: Moved abroad");
    expect(cancelled.text).toContain(`https://booking.example.test/admin#booking-${CODE}`);
    expect(clientCancelledArtistEmail(summary, ctx, { withdrawn: true, reason: null }).text).toContain("Причина од клиентот: не е наведена");
    const moved = clientMovedArtistEmail(
      { ...summary, start: local("2027-01-22", "19:00"), end: local("2027-01-22", "21:00") },
      ctx,
      { start: local("2027-01-20", "20:00"), end: local("2027-01-20", "22:00") },
    );
    expect(moved.text).toContain("Претходно време:");
    expect(moved.text).toContain("20:00 – 22:00");
    expect(moved.text).toContain("19:00 – 21:00");
  });
});
