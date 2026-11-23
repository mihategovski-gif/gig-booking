// Milestone 7, "done when": tasks 1, 2, 3 and 5 of the hourly job work on the
// REAL site, database and Gigs calendar, and are safe to run twice.
//
// Test bookings only: made-up example.com clients five months ahead, plus two
// old requests inserted directly (a declined one and an accepted one, 13
// months ago). Each situation is set up the way it happens for real: a hold
// that lapsed, a calendar write that failed, a server that stopped before
// deleting an event, and events the artist moved or deleted in Google. Never
// touches a blocking calendar (it is only read as free/busy, as every
// availability check does). Emails are recorded in the outbox, not sent.
// Everything the test creates is deleted at the end, also when a check fails.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { DateTime } from "luxon";
import type { JobReport } from "../../lib/cron";
import { calendarApi } from "../../lib/calendar";
import { adminDb, appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, DEPLOYED, expectNoAxeViolations, freeDate, outboxEmails, readOutbox, signInAsAdmin, takeTurn } from "./helpers";

const ZONE = "Europe/Skopje";
const MONTHS_AHEAD = 5; // booking-live uses 3 and admin-live 4; they may run at the same time
const TEST_NAME = "Cron e2e test";
const CLIENT = (n: string) => `e2e-cron-${n.toLowerCase()}@example.com`;

test.skip(DEPLOYED, "Needs the test server's CRON_SECRET and outbox; against a deployed site use npm run cron:hourly -- --url");
test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.setTimeout(300_000);

async function book(request: APIRequestContext, start: string, who: string): Promise<string> {
  const res = await request.post("/api/bookings", {
    // Each request from its own documentation address, so the 5-per-hour limit is not reached.
    headers: { "x-nf-client-connection-ip": `203.0.113.${10 + who.charCodeAt(0)}` },
    data: {
      acts: ["piano"],
      hours: 1,
      start,
      clientName: `${TEST_NAME} ${who} (deleted after the test)`,
      email: CLIENT(who),
      phone: "070000000",
      eventType: "Automated test",
      venueName: "Test venue",
      venueAddress: "Test address",
      locale: "en",
      consent: true,
      website: "",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { code: string }).code;
}

async function runJob(request: APIRequestContext): Promise<JobReport> {
  const res = await request.post("/api/cron/hourly", { headers: { Authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
  const body = await res.json();
  expect(res.status(), JSON.stringify(body)).toBe(200);
  return body as JobReport;
}

async function getEvent(eventId: string) {
  try {
    return (await calendarApi().events.get({ calendarId: await gigsCalendarId(), eventId })).data;
  } catch (error) {
    const status = (error as { status?: number; code?: number }).status ?? (error as { code?: number }).code;
    if (status === 404 || status === 410) return null;
    throw error;
  }
}

/** A finished request that ended about 13 months ago, inserted directly, as if it had aged. */
async function insertOld(status: "declined" | "accepted", who: string): Promise<string> {
  const code = `E2EOLD${randomBytes(3).toString("hex").toUpperCase()}`;
  const start = DateTime.utc().minus({ months: 13, days: 2 }).startOf("hour");
  const end = start.plus({ hours: 2 });
  const { data, error } = await adminDb()
    .from("bookings")
    .insert({
      code,
      status,
      starts_at: start.toISO(),
      ends_at: end.toISO(),
      block_range: `[${start.toISO()},${end.toISO()})`,
      expires_at: start.toISO(),
      client_name: `${TEST_NAME} ${who} (deleted after the test)`,
      email: CLIENT(who),
      phone: "070000000",
      event_type: "Automated test",
      venue_name: "Test venue",
      venue_address: "Test address",
      created_at: start.minus({ days: 20 }).toISO(),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not insert an old test booking: ${error?.message}`);
  await adminDb().from("booking_acts").insert({ booking_id: data.id, act_id: "piano" });
  return code;
}

async function update(code: string, values: Record<string, unknown>) {
  const { error } = await adminDb().from("bookings").update(values).eq("code", code);
  if (error) throw new Error(`Could not update the test booking: ${error.message}`);
}

/** The test's bookings and their events, to compare before and after the second run. */
async function state(codes: string[]) {
  const out: Record<string, unknown> = {};
  for (const code of codes) {
    const b = await findBooking(code);
    const event = b?.google_event_id ? await getEvent(b.google_event_id) : null;
    const { data } = await adminDb().from("bookings").select("calendar_mismatch").eq("code", code).maybeSingle();
    out[code] = b && { status: b.status, eventId: b.google_event_id, syncFailed: b.calendar_sync_failed, mismatch: data?.calendar_mismatch ?? null, eventUpdated: event?.updated ?? null };
  }
  return out;
}

test("the hourly job expires holds, retries calendar writes, flags Google changes and deletes old requests; a second run changes nothing", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Books real slots, so it runs once (desktop project)");
  // review-live.spec.ts runs the job too: one at a time, so neither run does the other's work.
  const release = await takeTurn("hourly-job");
  const startedAt = new Date(Date.now() - 5_000).toISOString();
  const codes: string[] = [];

  try {
    // --- Five 1-hour piano requests on one free day, three hours apart ----------------
    const month = DateTime.now().setZone(ZONE).plus({ months: MONTHS_AHEAD }).toFormat("yyyy-MM");
    const { date, slots } = await freeDate(request, month, { hours: 1, acts: "piano" }, 20);
    const spaced: typeof slots = [];
    for (const s of slots) if (!spaced.length || Date.parse(s.start) >= Date.parse(spaced.at(-1)!.start) + 3 * 3_600_000) spaced.push(s);
    expect(spaced.length, "five free starts three hours apart").toBeGreaterThanOrEqual(5);
    const [A, B, C, D, E] = ["A", "B", "C", "D", "E"];
    const code: Record<string, string> = {};
    for (const [i, who] of [A, B, C, D, E].entries()) {
      code[who] = await book(request, spaced[i].start, who);
      codes.push(code[who]);
    }
    code.OLD_DECLINED = await insertOld("declined", "F");
    codes.push(code.OLD_DECLINED);
    code.OLD_ACCEPTED = await insertOld("accepted", "G");
    codes.push(code.OLD_ACCEPTED);
    test.info().annotations.push({ type: "bookings", description: `${date}: ${JSON.stringify(code)}` });
    const gigs = await gigsCalendarId();
    const before = Object.fromEntries(await Promise.all([A, B, C, D, E].map(async (w) => [w, (await findBooking(code[w]))!] as const)));

    // B, task 2: creating its calendar event failed (as when Google is down).
    await calendarApi().events.delete({ calendarId: gigs, eventId: before[B].google_event_id!, sendUpdates: "none" });
    await update(code[B], { google_event_id: null, calendar_sync_failed: true });
    // C, task 2: declined, but the server stopped before deleting its event.
    await update(code[C], { status: "declined" });
    // D, task 3: the artist moved the event an hour later in Google.
    const dEvent = (await getEvent(before[D].google_event_id!))!;
    const movedStart = DateTime.fromISO(spaced[3].start).plus({ hours: 1 });
    await calendarApi().events.patch({
      calendarId: gigs,
      eventId: dEvent.id!,
      sendUpdates: "none",
      requestBody: { start: { dateTime: movedStart.toISO()!, timeZone: ZONE }, end: { dateTime: movedStart.plus({ hours: 1 }).toISO()!, timeZone: ZONE } },
    });
    // E, task 3: the artist deleted the event in Google.
    await calendarApi().events.delete({ calendarId: gigs, eventId: before[E].google_event_id!, sendUpdates: "none" });

    await page.goto(`/en/booking/${code[D]}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Request sent");
    await expect(page.getByTestId("status-pill")).toHaveText("Waiting for an answer");
    await expect(page.getByTestId("email-used")).toContainText(CLIENT(D));
    await expectNoAxeViolations(page);

    // A, task 1: the hold has lapsed (the artist did not answer in time). Done last, right
    // before the run: a booking request from another live test running at the same time
    // would expire it itself (edge case 1) and leave the job nothing to show.
    await update(code[A], { expires_at: new Date(Date.now() - 60_000).toISOString() });

    // ===== First run ========================================================================
    const first = await runJob(request);
    test.info().annotations.push({ type: "first run", description: JSON.stringify(first) });
    expect(first.ok).toBe(true);

    // Task 1: A expired, its event deleted, the client emailed.
    expect(first.expire.ok && first.expire.expired).toContain(code[A]);
    const a = (await findBooking(code[A]))!;
    expect([a.status, a.google_event_id]).toEqual(["expired", null]);
    expect(await getEvent(before[A].google_event_id!).then((e) => e === null || e.status === "cancelled")).toBe(true);
    const lapsedMail = await outboxEmails(startedAt, (m) => m.to === CLIENT(A) && m.subject.startsWith("Your request has lapsed"), 1);
    expect(lapsedMail[0].text).toContain(`/en/book`);

    // Task 2: B got a new tentative event; C's leftover event is gone.
    expect(first.calendarRetry.ok && first.calendarRetry.fixed).toEqual(expect.arrayContaining([code[B], code[C]]));
    expect(first.calendarRetry.ok && first.calendarRetry.stillFailing).toEqual([]);
    const b = (await findBooking(code[B]))!;
    expect(b.calendar_sync_failed).toBe(false);
    const bEvent = (await getEvent(b.google_event_id!))!;
    expect([bEvent.status, bEvent.summary, bEvent.extendedProperties?.private?.bookingId]).toEqual(["tentative", "PENDING · Пијано · Automated test", b.id]);
    const c = (await findBooking(code[C]))!;
    expect(c.google_event_id).toBeNull();
    expect(await appEventsFor(c.id, gigs)).toEqual([]);

    // Task 3: D flagged as moved (with Google's time), E as missing. The bookings are unchanged.
    const compare = first.calendarCompare;
    if (!compare.ok || "skipped" in compare) throw new Error(`compare did not run: ${JSON.stringify(compare)}`);
    expect(compare.flagged).toEqual(expect.arrayContaining([{ code: code[D], kind: "moved" }, { code: code[E], kind: "missing" }]));
    const { data: dRow } = await adminDb().from("bookings").select("starts_at, calendar_mismatch").eq("code", code[D]).single();
    expect(Date.parse(dRow!.starts_at)).toBe(Date.parse(spaced[3].start));
    expect(Date.parse(dRow!.calendar_mismatch.event_start)).toBe(movedStart.toMillis());
    expect((await findBooking(code[E]))!.status).toBe("pending");

    // Task 5: the old declined request is deleted, the old accepted gig is kept.
    expect(first.retention.ok && first.retention.deleted).toContain(code.OLD_DECLINED);
    expect(await findBooking(code.OLD_DECLINED)).toBeNull();
    expect((await findBooking(code.OLD_ACCEPTED))!.status).toBe("accepted");

    // ===== Second run, straight after: nothing left to do ====================================
    const rows = await state(codes);
    const ownMails = () => readOutbox(startedAt).filter((m) => m.to.startsWith("e2e-cron-")).length;
    const mails = ownMails();
    const second = await runJob(request);
    test.info().annotations.push({ type: "second run", description: JSON.stringify(second) });
    // Other live tests may run at the same time on the same database, so only this test's codes are checked.
    const mine = (list: string[] | false) => (list || []).filter((c) => codes.includes(c));
    expect(second.ok).toBe(true);
    expect(mine(second.expire.ok && second.expire.expired)).toEqual([]);
    expect(mine(second.calendarRetry.ok && second.calendarRetry.fixed)).toEqual([]);
    expect(mine(second.calendarRetry.ok && second.calendarRetry.stillFailing)).toEqual([]);
    const compare2 = second.calendarCompare;
    if (!compare2.ok || "skipped" in compare2) throw new Error(`compare did not run: ${JSON.stringify(compare2)}`);
    expect(mine(compare2.flagged.map((x) => x.code))).toEqual([]);
    expect(mine(compare2.cleared)).toEqual([]);
    expect(compare2.stillFlagged).toBeGreaterThanOrEqual(2);
    expect(mine(second.retention.ok && second.retention.deleted)).toEqual([]);
    expect(await state(codes)).toEqual(rows); // same rows, same events (Google's "updated" time unchanged)
    expect(ownMails()).toBe(mails); // no new email to this test's clients (other live tests share the outbox)

    // ===== Admin shows the flags; the status page shows the lapsed request ====================
    await signInAsAdmin(page);
    const dCard = page.locator(`[data-testid="request-card"][data-code="${code[D]}"]`);
    await expect(dCard.getByTestId("mismatch-note")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Свирки" }).click();
    const warning = page.getByTestId("mismatch-warning");
    await expect(warning).toBeVisible({ timeout: 30_000 });
    await expect(warning.locator(`[data-code="${code[D]}"]`)).toContainText("Во Google е преместен на");
    await expect(warning.locator(`[data-code="${code[E]}"]`)).toContainText("Настанот е избришан во Google Calendar.");
    await expectNoAxeViolations(page);
    await page.goto(`/en/booking/${code[A]}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Request lapsed");
    await expect(page.getByRole("link", { name: "Choose another date" })).toBeVisible();
  } finally {
    try {
      // Delete every booking this test made, with any Gigs calendar event carrying its id.
      const { data } = await adminDb().from("bookings").select("code").gte("created_at", startedAt).like("client_name", `${TEST_NAME} %`);
      for (const { code } of data ?? []) if (!codes.includes(code)) codes.push(code);
      for (const c of codes) {
        const booking = await findBooking(c);
        await deleteBookingByCode(c);
        if (booking) expect(await appEventsFor(booking.id, await gigsCalendarId())).toEqual([]);
        expect(await findBooking(c)).toBeNull();
      }
    } finally {
      release();
    }
  }
});
