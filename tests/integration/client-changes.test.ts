// Client cancel and reschedule (plan section 24, milestone 13) against a real
// PostgreSQL test database (PGlite, or TEST_DATABASE_URL; never DATABASE_URL),
// with a fake Google Calendar and a fake mailbox. Edge cases 19 to 25 of plan
// section 13, the history rows, the change-link limit, and the Reply-To.
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BookingRequest } from "@/lib/booking-request";
import { hashChangeToken } from "@/lib/client-changes";
import { bookingView } from "@/lib/admin-view";
import { handlePutSettings } from "@/lib/admin-api";
import { isAdminEmail } from "@/lib/admin-auth";
import { toSettingsForm, updateSettingsArgs, adminSettingsSchema } from "@/lib/admin-settings";
import { ADMIN_EMAIL, APP_URL, bookingEnv, ts } from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";

const local = (date: string, time: string) => DateTime.fromISO(`${date}T${time}`, { zone: ZONE }).toUTC();
const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;
const plusDays = (date: string, days: number) => DateTime.fromISO(date, { zone: ZONE }).plus({ days }).toISODate()!;

const TODAY = DateTime.now().setZone(ZONE).toISODate()!;
const DATE = plusDays(TODAY, 30);

describe.skipIf(!available)("client cancel and reschedule (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;
  /** The time the services see; moved by the deadline tests. */
  let clock: DateTime;

  beforeEach(async () => {
    t = await openTestDb();
    clock = DateTime.utc();
    env = await bookingEnv(t, { now: () => clock });
  });
  afterEach(async () => {
    await t.close();
  });

  /** An accepted gig with a calendar event (added in admin), and an empty mailbox. */
  async function gig(options: { date?: string; time?: string; hours?: number; email?: string | null } = {}) {
    const result = await env.admin.createManualGig({
      acts: ["piano"],
      start: iso(local(options.date ?? DATE, options.time ?? "20:00")),
      hours: options.hours ?? 2,
      clientName: "Ana Petrovska",
      email: options.email === undefined ? "ana@example.com" : options.email,
      phone: "+389 70 123 456",
      eventType: "Wedding",
      venueName: "Lake Hotel",
      venueAddress: "Quay 1, Ohrid",
      guests: 80,
      notes: null,
      locale: "en",
    });
    if (!result.ok) throw new Error(`gig not created: ${JSON.stringify(result)}`);
    env.mailbox.length = 0;
    const row = (await env.booking(result.booking.code))!;
    return { id: result.booking.id, code: result.booking.code, eventId: String(row.google_event_id) };
  }

  /** A pending web request, and an empty mailbox. */
  async function pending(overrides: Partial<BookingRequest> = {}) {
    const r = await env.service.createRequest({
      acts: ["piano"],
      hours: 2,
      start: iso(local(DATE, "20:00")),
      clientName: "Ana Petrovska",
      email: "ana@example.com",
      phone: "+389 70 123 456",
      eventType: "Wedding",
      venueName: "Lake Hotel",
      venueAddress: "Quay 1, Ohrid",
      guests: 80,
      notes: null,
      locale: "en",
      consent: true,
      website: "",
      ...overrides,
    } as BookingRequest);
    if (r.kind !== "created") throw new Error(`booking not created: ${r.kind}`);
    env.mailbox.length = 0;
    const row = (await env.booking(r.code))!;
    return { id: String(row.id), code: r.code, eventId: String(row.google_event_id) };
  }

  /** "Cancel or change" on the status page, then the token from the emailed link. */
  async function link(code: string): Promise<string> {
    const before = env.mailbox.length;
    await env.clientChanges.sendLink(code);
    const mail = env.mailbox.at(-1);
    if (env.mailbox.length !== before + 1 || !mail) throw new Error("no change link was sent");
    const match = mail.text.match(/\/manage\?token=([A-Za-z0-9_-]{43})/);
    if (!match) throw new Error("no token in the email");
    return match[1];
  }

  const offered = async (date: string, hours = 2) =>
    (await env.availability.dateSlots({ date, hours, acts: ["piano"] }, { fresh: true })).slots.map((s) => s.start);
  const changes = async (id: string) =>
    (
      await env.db.query<{ actor: string; kind: string; reason: string | null }>(
        "select actor, kind, reason from booking_changes where booking_id = $1 order by created_at",
        [id],
      )
    ).rows;

  describe("done when: move, then cancel, through the emailed link", () => {
    it("moves an accepted gig to a free time; the calendar, the times offered and both emails follow", async () => {
      const g = await gig();
      const token = await link(g.code);

      // The link email: to the booking's address, with the manage page link.
      const linkMail = env.mailbox[0];
      expect(linkMail.to).toBe("ana@example.com");
      expect(linkMail.subject).toMatch(/^Your link to change the booking · /);
      expect(linkMail.text).toContain(`${APP_URL}/en/booking/${g.code}/manage?token=${token}`);
      expect(linkMail.text).toContain("The link works once, for 60 minutes");
      // Only the hash is stored.
      const stored = (await env.booking(g.code))!;
      expect(stored.manage_token_hash).toBe(hashChangeToken(token));
      expect(JSON.stringify(stored)).not.toContain(token);

      const view = await env.clientChanges.view(g.code, token);
      if (!view.ok) throw new Error("view refused");
      expect(view.options).toEqual({ canCancel: true, canWithdraw: false, canReschedule: true, lastChangeDate: plusDays(DATE, -3) });
      expect(view.hours).toBe(2);

      // Free dates and times: only shapes of GET /api/availability, the gig's own date is free for it.
      const month = await env.clientChanges.availability(g.code, token, { month: DATE.slice(0, 7) });
      if (!month.ok || !("dates" in month.body)) throw new Error("month refused");
      expect(Object.keys(month.body).sort()).toEqual(["dates", "month"]);
      expect(month.body.dates[DATE]).toBe(true);
      const newDate = plusDays(DATE, 1);
      const day = await env.clientChanges.availability(g.code, token, { date: newDate });
      if (!day.ok || !("slots" in day.body)) throw new Error("date refused");
      const newStart = iso(local(newDate, "19:00"));
      expect(day.body.slots.map((s) => s.start)).toContain(newStart);
      expect(Object.keys(day.body.slots[0]).sort()).toEqual(["end", "label", "start"]);

      env.mailbox.length = 0;
      const moved = await env.clientChanges.reschedule(g.code, token, newStart);
      if (!moved.ok) throw new Error(`reschedule refused: ${JSON.stringify(moved)}`);
      expect(iso(moved.booking.start)).toBe(newStart);
      expect(iso(moved.booking.end)).toBe(iso(local(newDate, "21:00"))); // same length

      const row = (await env.booking(g.code))!;
      expect(iso(ts(row.starts_at))).toBe(newStart);
      expect(row.status).toBe("accepted");
      expect(row.manage_token_hash).toBeNull(); // the link is used up
      // The same calendar event, moved.
      expect(row.google_event_id).toBe(g.eventId);
      expect(iso(env.calendar.events.get(g.eventId)!.input.start)).toBe(newStart);

      // The old time is offered again, the new one is not.
      expect(await offered(DATE)).toContain(iso(local(DATE, "20:00")));
      expect(await offered(newDate)).not.toContain(newStart);

      const client = env.mailbox.find((m) => m.to === "ana@example.com")!;
      expect(client.subject).toMatch(/^New time for your booking · /);
      expect(client.text).toContain("As you asked, your booking has moved to a new time.");
      expect(client.text).toContain("19:00 – 21:00");
      expect(client.text).toContain(`You can cancel or change it online until`);
      const artist = env.mailbox.find((m) => m.to === ADMIN_EMAIL)!;
      expect(artist.subject).toMatch(/^Клиентот ја премести свирката: /);
      expect(artist.text).toContain("20:00 – 22:00");
      expect(artist.text).toContain("19:00 – 21:00");
      expect(env.mailbox).toHaveLength(2);

      expect(await changes(g.id)).toEqual([{ actor: "client", kind: "reschedule", reason: null }]);
      // The used link does nothing more.
      expect(await env.clientChanges.reschedule(g.code, token, iso(local(newDate, "20:00")))).toEqual({ ok: false, status: 401, error: "invalid_link" });
    });

    it("cancels an accepted gig with a reason: the event is deleted, the time is free, both sides are told", async () => {
      const g = await gig();
      const token = await link(g.code);
      env.mailbox.length = 0;

      const result = await env.clientChanges.cancel(g.code, token, "  The wedding moved abroad.  ");
      if (!result.ok) throw new Error(`cancel refused: ${JSON.stringify(result)}`);
      expect(result.booking.status).toBe("cancelled");
      expect(result.booking.cancelledBy).toBe("client");

      const row = (await env.booking(g.code))!;
      expect([row.status, row.cancelled_by, row.cancel_reason, row.manage_token_hash]).toEqual([
        "cancelled",
        "client",
        "The wedding moved abroad.",
        null,
      ]);
      expect(env.calendar.deleted).toEqual([g.eventId]);
      expect(await offered(DATE)).toContain(iso(local(DATE, "20:00")));

      const client = env.mailbox.find((m) => m.to === "ana@example.com")!;
      expect(client.subject).toMatch(/^Your booking is cancelled · /);
      expect(client.text).toContain("As you asked, the booking below is cancelled.");
      const artist = env.mailbox.find((m) => m.to === ADMIN_EMAIL)!;
      expect(artist.subject).toMatch(/^Клиентот откажа: /);
      expect(artist.text).toContain("Причина од клиентот: The wedding moved abroad.");
      expect(env.mailbox).toHaveLength(2);

      expect(await changes(g.id)).toEqual([{ actor: "client", kind: "cancel", reason: "The wedding moved abroad." }]);
      // Admin shows who cancelled, and the history.
      const [b] = await env.admin.list(["cancelled"]);
      const v = bookingView(b, { zone: ZONE, acts: (await env.data.loadConfig()).acts }, clock);
      expect(v.statusLabel).toBe("Откажано од клиентот");
      expect(v.changeLines).toHaveLength(2);
      expect(v.changeLines[0]).toMatch(/клиентот ја откажа$/);
      expect(v.changeLines[1]).toBe("Причина од клиентот: The wedding moved abroad.");
    });
  });

  it("a pending request can be withdrawn at any time; it cannot be moved online", async () => {
    const p = await pending();
    const token = await link(p.code);
    const view = await env.clientChanges.view(p.code, token);
    if (!view.ok) throw new Error("view refused");
    expect(view.options).toEqual({ canCancel: false, canWithdraw: true, canReschedule: false, lastChangeDate: null });
    expect(await env.clientChanges.availability(p.code, token, { month: DATE.slice(0, 7) })).toEqual({ ok: false, status: 409, error: "not_changeable" });
    expect(await env.clientChanges.reschedule(p.code, token, iso(local(DATE, "21:00")))).toEqual({ ok: false, status: 409, error: "not_changeable" });

    env.mailbox.length = 0;
    const result = await env.clientChanges.cancel(p.code, token, null);
    if (!result.ok) throw new Error("withdraw refused");
    expect(result.booking.withdrawn).toBe(true);
    const row = (await env.booking(p.code))!;
    expect([row.status, row.cancelled_by]).toEqual(["cancelled", "client"]);
    expect(env.calendar.deleted).toEqual([p.eventId]);
    expect(await offered(DATE)).toContain(iso(local(DATE, "20:00")));
    expect(env.mailbox).toHaveLength(2);
    expect(env.mailbox.find((m) => m.to === "ana@example.com")!.subject).toMatch(/^Your request is withdrawn · /);
    expect(env.mailbox.find((m) => m.to === ADMIN_EMAIL)!.subject).toMatch(/^Повлечено барање: /);
    expect(await changes(p.id)).toEqual([{ actor: "client", kind: "withdraw", reason: null }]);
  });

  describe("edge case 19: the deadline is local calendar dates", () => {
    const G = plusDays(TODAY, 12);

    it("cancelling works at 23:59 three days before and is refused at 00:00 two days before, by the service and by the database", async () => {
      clock = local(plusDays(G, -3), "23:30");
      const a = await gig({ date: G });
      const tokenA = await link(a.code);
      clock = local(plusDays(G, -3), "23:59");
      const ok = await env.clientChanges.cancel(a.code, tokenA, null);
      expect(ok.ok).toBe(true);

      clock = local(plusDays(G, -3), "23:30");
      const b = await gig({ date: G, time: "15:00" });
      const tokenB = await link(b.code);
      clock = local(plusDays(G, -2), "00:00");
      const view = await env.clientChanges.view(b.code, tokenB);
      if (!view.ok) throw new Error("view refused");
      expect(view.options).toEqual({ canCancel: false, canWithdraw: false, canReschedule: false, lastChangeDate: plusDays(G, -3) });
      expect(await env.clientChanges.cancel(b.code, tokenB, null)).toEqual({ ok: false, status: 409, error: "too_late" });
      // The database checks the deadline itself, inside the transaction.
      expect(await env.clientStore.cancel(b.id, hashChangeToken(tokenB), null, clock)).toEqual({ result: "too_late" });
      expect((await env.booking(b.code))!.status).toBe("accepted");
      // After the deadline no link is sent at all.
      env.mailbox.length = 0;
      await env.clientChanges.sendLink(b.code);
      expect(env.mailbox).toEqual([]);
    });

    it("a new date must also be at least 3 days away", async () => {
      clock = local(TODAY, "10:00");
      const g = await gig({ date: plusDays(TODAY, 10) });
      const token = await link(g.code);
      const view = await env.clientChanges.view(g.code, token);
      if (!view.ok) throw new Error("view refused");
      expect(view.earliestDate).toBe(plusDays(TODAY, 3));

      const month = await env.clientChanges.availability(g.code, token, { month: plusDays(TODAY, 2).slice(0, 7) });
      if (!month.ok || !("dates" in month.body)) throw new Error("month refused");
      expect(month.body.dates[plusDays(TODAY, 2)]).toBe(false);
      const tooSoon = await env.clientChanges.availability(g.code, token, { date: plusDays(TODAY, 2) });
      expect(tooSoon).toEqual({ ok: true, body: { date: plusDays(TODAY, 2), slots: [] } });

      expect(await env.clientChanges.reschedule(g.code, token, iso(local(plusDays(TODAY, 2), "20:00")))).toMatchObject({ ok: false, status: 400 });
      // The database refuses it too.
      const start = local(plusDays(TODAY, 2), "20:00");
      expect(
        await env.clientStore.reschedule(g.id, hashChangeToken(token), start, start.plus({ hours: 2 }), { start: start.minus({ minutes: 30 }), end: start.plus({ hours: 2, minutes: 15 }) }, clock),
      ).toEqual({ result: "too_soon" });
      // Three days away is fine.
      const ok = await env.clientChanges.reschedule(g.code, token, iso(local(plusDays(TODAY, 3), "20:00")));
      expect(ok.ok).toBe(true);
    });
  });

  it("edge case 20: a time taken while the client chooses fails with slot_taken and nothing changes", async () => {
    const g = await gig();
    const token = await link(g.code);
    const newDate = plusDays(DATE, 2);
    const start = local(newDate, "20:00");
    expect(await offered(newDate)).toContain(iso(start));

    // Something appears in the artist's calendar before Confirm.
    env.calendar.blocking.push({ start: start.minus({ hours: 1 }), end: start.plus({ hours: 1 }) });
    env.mailbox.length = 0;
    expect(await env.clientChanges.reschedule(g.code, token, iso(start))).toEqual({ ok: false, status: 409, error: "slot_taken" });
    // Another client's request takes the next day's time.
    env.calendar.blocking.length = 0;
    const otherDate = plusDays(DATE, 3);
    await pending({ start: iso(local(otherDate, "20:00")), email: "marko@example.com" });
    expect(await env.clientChanges.reschedule(g.code, token, iso(local(otherDate, "20:00")))).toEqual({ ok: false, status: 409, error: "slot_taken" });
    // And the database refuses an overlap even when asked directly.
    const clash = local(otherDate, "20:30");
    expect(
      (await env.clientStore.reschedule(g.id, hashChangeToken(token), clash, clash.plus({ hours: 2 }), { start: clash.minus({ minutes: 30 }), end: clash.plus({ hours: 2, minutes: 15 }) }, clock)).result,
    ).toBe("slot_taken");

    const row = (await env.booking(g.code))!;
    expect(iso(ts(row.starts_at))).toBe(iso(local(DATE, "20:00")));
    expect(row.manage_token_hash).toBe(hashChangeToken(token)); // still usable
    expect(env.mailbox).toEqual([]);
    expect(await changes(g.id)).toEqual([]);
    // A time that is not offered at all (off the slot step) is refused the same way.
    expect(await env.clientChanges.reschedule(g.code, token, iso(local(plusDays(DATE, 4), "20:10")))).toEqual({ ok: false, status: 409, error: "slot_taken" });
  });

  it("edge case 21: moving a gig one hour later the same evening works (the booking ignores itself)", async () => {
    const g = await gig({ time: "19:00" });
    const token = await link(g.code);
    const later = iso(local(DATE, "20:00"));
    const day = await env.clientChanges.availability(g.code, token, { date: DATE });
    if (!day.ok || !("slots" in day.body)) throw new Error("date refused");
    expect(day.body.slots.map((s) => s.start)).toContain(later);
    expect(day.body.slots.map((s) => s.start)).not.toContain(iso(local(DATE, "19:00"))); // its current time is not offered
    const moved = await env.clientChanges.reschedule(g.code, token, later);
    expect(moved.ok).toBe(true);
    expect(iso(ts((await env.booking(g.code))!.starts_at))).toBe(later);
  });

  describe("edge case 22: only the emailed link allows anything", () => {
    it("no token, a made-up token, an expired token and a used token are refused and change nothing", async () => {
      const g = await gig();
      const madeUp = "A".repeat(43);
      expect(await env.clientChanges.view(g.code, madeUp)).toEqual({ ok: false, status: 401, error: "invalid_link" });
      expect(await env.clientChanges.cancel(g.code, "", null)).toEqual({ ok: false, status: 401, error: "invalid_link" });
      expect(await env.clientChanges.cancel(g.code, madeUp, null)).toEqual({ ok: false, status: 401, error: "invalid_link" });

      const token = await link(g.code);
      // Opening the link (the page, the free times) changes nothing.
      await env.clientChanges.view(g.code, token);
      await env.clientChanges.availability(g.code, token, { month: DATE.slice(0, 7) });
      expect((await env.booking(g.code))!.status).toBe("accepted");

      // Another booking's code with this token: refused.
      const other = await gig({ date: plusDays(DATE, 5) });
      expect(await env.clientChanges.cancel(other.code, token, null)).toEqual({ ok: false, status: 401, error: "invalid_link" });

      clock = clock.plus({ minutes: 61 });
      expect(await env.clientChanges.cancel(g.code, token, null)).toEqual({ ok: false, status: 401, error: "invalid_link" });
      expect(await env.clientStore.cancel(g.id, hashChangeToken(token), null, clock)).toEqual({ result: "invalid_link" });

      const fresh = await link(g.code);
      expect((await env.clientChanges.cancel(g.code, fresh, null)).ok).toBe(true);
      expect(await env.clientChanges.cancel(g.code, fresh, null)).toEqual({ ok: false, status: 401, error: "invalid_link" });
      expect(await changes(g.id)).toHaveLength(1);
      expect(await changes(other.id)).toEqual([]);
    });

    it("one link per booking per 5 minutes; a new link replaces the old one", async () => {
      const g = await gig();
      const first = await link(g.code);
      await env.clientChanges.sendLink(g.code); // too soon: nothing sent
      expect(env.mailbox).toHaveLength(1);
      expect((await env.clientChanges.view(g.code, first)).ok).toBe(true);

      clock = clock.plus({ minutes: 5 });
      const second = await link(g.code);
      expect(env.mailbox).toHaveLength(2);
      expect(await env.clientChanges.view(g.code, first)).toEqual({ ok: false, status: 401, error: "invalid_link" });
      expect((await env.clientChanges.view(g.code, second)).ok).toBe(true);
    });
  });

  it("edge case 23: after the artist cancels, the client's reschedule is refused", async () => {
    const g = await gig();
    const token = await link(g.code);
    expect((await env.admin.cancel(g.id, {})).ok).toBe(true);
    env.mailbox.length = 0;
    expect(await env.clientChanges.reschedule(g.code, token, iso(local(plusDays(DATE, 1), "20:00")))).toEqual({
      ok: false,
      status: 409,
      error: "not_changeable",
    });
    const start = local(plusDays(DATE, 1), "20:00");
    expect(
      await env.clientStore.reschedule(g.id, hashChangeToken(token), start, start.plus({ hours: 2 }), { start: start.minus({ minutes: 30 }), end: start.plus({ hours: 2, minutes: 15 }) }, clock),
    ).toEqual({ result: "not_changeable" });
    expect(await env.clientStore.cancel(g.id, hashChangeToken(token), null, clock)).toEqual({ result: "not_changeable" });
    expect(env.mailbox).toEqual([]);
    expect(await changes(g.id)).toEqual([{ actor: "artist", kind: "cancel", reason: null }]);
  });

  it("edge case 24: across a clock change, the deadline is still whole local days", async () => {
    // Gig on 2027-03-31; the last day is 2027-03-28, the day the clocks go forward.
    clock = local("2027-03-28", "23:15");
    const g = await gig({ date: "2027-03-31" });
    const token = await link(g.code);
    clock = local("2027-03-28", "23:45");
    expect(await env.clientStore.cancel(g.id, hashChangeToken("x".repeat(43)), null, clock)).toEqual({ result: "invalid_link" });
    const view = await env.clientChanges.view(g.code, token);
    if (!view.ok) throw new Error("view refused");
    expect(view.options.canCancel).toBe(true);
    clock = local("2027-03-29", "00:00");
    expect(await env.clientChanges.cancel(g.code, token, null)).toEqual({ ok: false, status: 409, error: "too_late" });
    expect(await env.clientStore.cancel(g.id, hashChangeToken(token), null, clock)).toEqual({ result: "too_late" });
  });

  it("edge case 25: a gig without an email gets no link and no online option", async () => {
    const g = await gig({ email: null });
    await env.clientChanges.sendLink(g.code);
    expect(env.mailbox).toEqual([]);
    expect((await env.booking(g.code))!.manage_token_hash).toBeNull();
  });

  describe("artist actions record the history too", () => {
    it("Cancel \"at the client's request\" counts as the client's, with the client's wording", async () => {
      const g = await gig();
      const result = await env.admin.cancel(g.id, { clientRequested: true });
      expect(result.ok).toBe(true);
      const row = (await env.booking(g.code))!;
      expect(row.cancelled_by).toBe("client");
      expect(env.mailbox[0].text).toContain("As you asked, the booking below is cancelled.");
      expect(await changes(g.id)).toEqual([{ actor: "client", kind: "cancel", reason: null }]);
    });

    it("Change time and a plain Cancel are the artist's", async () => {
      const g = await gig();
      expect((await env.admin.changeTime(g.id, { start: iso(local(DATE, "21:00")), hours: 2 })).ok).toBe(true);
      expect((await env.admin.cancel(g.id, { message: "Sorry" })).ok).toBe(true);
      expect((await env.booking(g.code))!.cancelled_by).toBe("artist");
      expect(await changes(g.id)).toEqual([
        { actor: "artist", kind: "reschedule", reason: null },
        { actor: "artist", kind: "cancel", reason: null },
      ]);
      expect(env.mailbox.at(-1)!.text).toContain("The artist has cancelled the booking below.");
    });
  });

  it("Settings save the deadline and the contact details; a caller that does not send them keeps them; the admin-address warning", async () => {
    const form = toSettingsForm(await env.settingsStore.load());
    expect([form.settings.clientChangeDays, form.settings.contactEmail, form.settings.contactPhone]).toEqual([3, "", ""]);
    form.settings.clientChangeDays = 5;
    form.settings.contactEmail = " Bookings@Example.org ";
    form.settings.contactPhone = "+389 70 000 111";
    const r = await handlePutSettings(form, { store: env.settingsStore, isAdminEmail: (e) => isAdminEmail(e, "artist@example.test, bookings@example.org") });
    expect(r.status).toBe(200);
    const body = r.body as ReturnType<typeof toSettingsForm> & { warnings: { contactEmailIsAdmin: boolean } };
    expect([body.settings.clientChangeDays, body.settings.contactEmail, body.settings.contactPhone]).toEqual([5, "Bookings@Example.org", "+389 70 000 111"]);
    expect(body.warnings).toEqual({ contactEmailIsAdmin: true });
    expect(JSON.stringify(body)).not.toContain("artist@example.test");

    // The previous version of the code (during a deploy) sends none of the three: they are kept.
    const args = updateSettingsArgs(adminSettingsSchema.parse(toSettingsForm(await env.settingsStore.load())));
    const old = { ...args.p_settings } as Record<string, unknown>;
    delete old.client_change_days;
    delete old.contact_email;
    delete old.contact_phone;
    await env.db.query("select update_admin_settings($1::jsonb, $2::jsonb, $3::jsonb)", [JSON.stringify(old), JSON.stringify(args.p_hours), JSON.stringify(args.p_acts)]);
    const kept = (await env.settingsStore.load()).settings;
    expect([kept.clientChangeDays, kept.contactEmail, kept.contactPhone]).toEqual([5, "Bookings@Example.org", "+389 70 000 111"]);

    // Emptying a field clears it; a bad email is refused.
    const cleared = toSettingsForm(await env.settingsStore.load());
    cleared.settings.contactPhone = "  ";
    expect((await handlePutSettings(cleared, { store: env.settingsStore })).status).toBe(200);
    expect((await env.settingsStore.load()).settings.contactPhone).toBeNull();
    cleared.settings.contactEmail = "not an address";
    expect((await handlePutSettings(cleared, { store: env.settingsStore })).status).toBe(400);
    cleared.settings.contactEmail = "";
    cleared.settings.clientChangeDays = 61;
    expect((await handlePutSettings(cleared, { store: env.settingsStore })).status).toBe(400);
  });

  it("the contact details from settings are the Reply-To of client emails and are listed in them; artist emails have none", async () => {
    await env.db.query("update settings set contact_email = 'hello@example.org', contact_phone = '+389 70 000 111'");
    const g = await gig();
    await link(g.code);
    const mail = env.mailbox[0];
    expect(mail.replyTo).toBe("hello@example.org");
    expect(mail.text).toContain("Contact email: hello@example.org");
    expect(mail.text).toContain("Contact phone: +389 70 000 111");
    env.mailbox.length = 0;
    await pending({ start: iso(local(plusDays(DATE, 6), "20:00")) });
    // pending() clears the mailbox, so send a new one and look at both sides.
    await env.service.createRequest({
      acts: ["piano"],
      hours: 2,
      start: iso(local(plusDays(DATE, 7), "20:00")),
      clientName: "Marko",
      email: "marko@example.com",
      phone: "+389 70 999 888",
      eventType: "Party",
      venueName: "Club",
      venueAddress: "Street 2",
      locale: "mk",
      consent: true,
      website: "",
    } as BookingRequest);
    expect(env.mailbox.find((m) => m.to === "marko@example.com")!.replyTo).toBe("hello@example.org");
    expect(env.mailbox.find((m) => m.to === ADMIN_EMAIL)!.replyTo).toBeUndefined();
  });
});
