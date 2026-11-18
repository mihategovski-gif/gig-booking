// Milestone 5, "done when": two browsers send a request for the same slot at
// the same moment. One gets the status page, the other "That time was just
// taken"; the database holds one pending booking; the pending event appears on
// the Gigs calendar.
//
// This test uses the REAL site, database and Gigs calendar. Emails are not
// sent: the test server records them in the outbox, and the test checks that
// the winner's client and the artist got one each and the other client none.
// So that the two requests are from different clients and not one client
// pressing send twice (edge case 8), browser B asks for the same date and
// start time but 30 minutes shorter; the two gigs overlap completely.
// Everything the test creates is deleted at the end, also when a check fails.
// It never touches the blocking calendars.
import { expect, test, devices, type Page } from "@playwright/test";
import "../../scripts/db/env";
import { adminDb, appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { calendarApi } from "../../lib/calendar";
import { ADMIN_EMAIL, DEPLOYED, outboxEmails, readOutbox } from "./helpers";

const MONTHS_AHEAD = 3; // far from the artist's near-term plans
const TAKEN = { mk: "Тој термин штотуку беше зафатен. Изберете друг.", en: "That time was just taken. Please choose another." };
const FAILED = { mk: "Барањето не можеше да се испрати.", en: "Your request could not be sent." };
const TEST_NAME = "Automated test";
const CLIENT = { A: "e2e-client-a@example.com", B: "e2e-client-b@example.com" };

test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed for the artist's email");
test.skip(DEPLOYED, "Against a deployed site this would send real emails; see npm run test:e2e:real-email");
test.setTimeout(180_000);

/** Bookings this test made: created after it started, with its client names and test addresses. */
async function bookingsCreatedByThisTest(since: string) {
  const { data, error } = await adminDb()
    .from("bookings")
    .select("code, client_name")
    .gte("created_at", since)
    .in("email", [CLIENT.A, CLIENT.B])
    .like("client_name", `${TEST_NAME} %`);
  if (error) throw new Error(`Could not look up test bookings: ${error.message}`);
  return data ?? [];
}

async function openMonth(page: Page, locale: "mk" | "en") {
  await page.goto(`/${locale}/book?acts=piano`);
  const calendar = page.getByTestId("month-calendar");
  await expect(calendar).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  for (let i = 0; i < MONTHS_AHEAD; i++) {
    await page.getByRole("button", { name: locale === "mk" ? "Следен месец" : "Next month" }).click();
    await expect(calendar).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  }
  return calendar;
}

async function fillDetails(page: Page, locale: "mk" | "en", who: string, email: string) {
  const label = locale === "mk"
    ? { name: "Име и презиме", email: "Е-пошта", phone: "Телефон", type: "Вид на настан", venue: "Име на местото", address: "Адреса на местото" }
    : { name: "Full name", email: "Email", phone: "Phone", type: "Type of event", venue: "Venue name", address: "Venue address" };
  await page.getByLabel(label.name).fill(`${TEST_NAME} ${who} (deleted after the test)`);
  await page.getByLabel(label.email).fill(email);
  await page.getByLabel(label.phone).fill("070000000");
  await page.getByLabel(label.type).fill("Automated test");
  await page.getByLabel(label.venue).fill("Test venue");
  await page.getByLabel(label.address).fill("Test address");
  await page.getByRole("checkbox").check();
}

/** The booking code if the page moves to the status page, "taken", or "failed" (any other error). */
function outcome(page: Page, locale: "mk" | "en"): Promise<{ code: string } | "taken" | "failed"> {
  const toStatus = page
    .waitForURL(/\/booking\/[A-Z0-9]{10}$/, { timeout: 90_000 })
    .then(() => ({ code: /\/booking\/([A-Z0-9]{10})$/.exec(page.url())![1] }));
  const taken = page
    .getByRole("alert")
    .filter({ hasText: TAKEN[locale] })
    .waitFor({ timeout: 90_000 })
    .then(() => "taken" as const);
  const failed = page
    .getByRole("alert")
    .filter({ hasText: FAILED[locale] })
    .waitFor({ timeout: 90_000 })
    .then(() => "failed" as const);
  for (const p of [toStatus, taken, failed]) p.catch(() => {});
  return Promise.race([toStatus, taken, failed]);
}

test("two browsers request the same slot at once: one booking, one 'just taken', a pending Gigs event", async ({ browser, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Books a real slot, so it runs once (desktop project), not per device");
  const startedAt = new Date(Date.now() - 5_000).toISOString();
  const codes: string[] = [];

  const ctxA = await browser.newContext({ ...devices["Desktop Chrome"] });
  const ctxB = await browser.newContext({ ...devices["Pixel 7"] });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  try {
    // Browser A (Macedonian, desktop) picks the first free date and time three months ahead.
    const calA = await openMonth(a, "mk");
    const date = await calA.locator("button[data-date]").first().getAttribute("data-date");
    expect(date, "a free date three months ahead").toBeTruthy();
    await calA.locator(`button[data-date="${date}"]`).click();
    const slotA = a.getByTestId("slots").getByRole("button").first();
    await expect(slotA).toBeVisible({ timeout: 30_000 });
    const start = (await slotA.getAttribute("data-start"))!;
    await slotA.click();
    await a.getByRole("button", { name: "Продолжи со вашите податоци" }).click();
    await fillDetails(a, "mk", "A", CLIENT.A);

    // Browser B (English, phone) picks the same date and time, 30 minutes shorter.
    const calB = await openMonth(b, "en");
    await b.getByRole("button", { name: "Shorter" }).click();
    await expect(b.getByTestId("hours")).toHaveText("3.5 h");
    await expect(calB).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await calB.locator(`button[data-date="${date}"]`).click();
    const slotB = b.locator(`[data-testid="slots"] button[data-start="${start}"]`);
    await expect(slotB).toBeVisible({ timeout: 30_000 });
    await slotB.click();
    await b.getByRole("button", { name: "Continue to your details" }).click();
    await fillDetails(b, "en", "B", CLIENT.B);

    // Both press send at the same moment.
    const results = Promise.all([outcome(a, "mk"), outcome(b, "en")]);
    await Promise.all([
      a.getByRole("button", { name: "Испрати барање за резервација" }).click(),
      b.getByRole("button", { name: "Send booking request" }).click(),
    ]);
    const [ra, rb] = await results;
    for (const r of [ra, rb]) if (typeof r === "object") codes.push(r.code);
    test.info().annotations.push({ type: "booking", description: `date ${date}, start ${start}, codes ${codes.join(", ") || "none"}` });

    // Exactly one success and one "just taken".
    const kind = (r: typeof ra) => (typeof r === "object" ? "booked" : r);
    expect([kind(ra), kind(rb)].sort()).toEqual(["booked", "taken"]);
    const code = codes[0];
    const loser = ra === "taken" ? { page: a, locale: "mk" as const, name: "A" } : { page: b, locale: "en" as const, name: "B" };
    const winner = ra === "taken" ? { name: "B", hours: 3.5 } : { name: "A", hours: 4 };

    // The database holds one pending booking for the winner and none for the other client.
    const booking = (await findBooking(code))!;
    expect(booking.status).toBe("pending");
    expect(new Date(booking.starts_at).getTime()).toBe(new Date(start).getTime());
    expect(new Date(booking.ends_at).getTime() - new Date(start).getTime()).toBe(winner.hours * 3_600_000);
    const mine = await bookingsCreatedByThisTest(startedAt);
    expect(mine.map((r) => r.code)).toEqual([code]);
    expect(mine[0].client_name).toContain(`${TEST_NAME} ${winner.name} `);

    // The pending event is on the Gigs calendar.
    expect(booking.calendar_sync_failed).toBe(false);
    expect(booking.google_event_id).toBeTruthy();
    const gigs = await gigsCalendarId();
    const event = (await calendarApi().events.get({ calendarId: gigs, eventId: booking.google_event_id! })).data;
    expect(event.status).toBe("tentative");
    expect(event.summary).toBe("PENDING · Пијано · Automated test");
    expect(event.extendedProperties?.private?.bookingId).toBe(booking.id);
    expect(new Date(event.start!.dateTime!).getTime()).toBe(new Date(start).getTime());

    // The other browser is back at the calendar; its time list no longer offers that time.
    await expect(loser.page.getByRole("alert").filter({ hasText: TAKEN[loser.locale] })).toBeVisible();
    await expect(loser.page.getByTestId("slots").getByRole("button").first()).toBeVisible({ timeout: 30_000 });
    await expect(loser.page.locator(`[data-testid="slots"] button[data-start="${start}"]`)).toHaveCount(0);

    // Emails, recorded instead of sent: the winner and the artist, nobody else.
    const winnerAddress = winner.name === "A" ? CLIENT.A : CLIENT.B;
    const loserAddress = winner.name === "A" ? CLIENT.B : CLIENT.A;
    const [received] = await outboxEmails(startedAt, (m) => m.to === winnerAddress, 1);
    expect(received.subject).toMatch(winner.name === "A" ? /^Вашето барање е примено · / : /^Your request has been received · /);
    expect(received.text).toContain(code);
    expect(received.text).toContain(`/booking/${code}`);
    const [artist] = await outboxEmails(startedAt, (m) => m.to === ADMIN_EMAIL && m.text.includes(code), 1);
    expect(artist.subject).toMatch(/^Ново барање: Пијано · /);
    expect(artist.text).toContain(winnerAddress);
    expect(readOutbox(startedAt).filter((m) => m.to === loserAddress)).toEqual([]);

    // And the public availability no longer offers it either.
    const after = await request.get(`/api/availability?date=${date}&hours=4&acts=piano`);
    expect((await after.json()).slots.map((s: { start: string }) => s.start)).not.toContain(start);
  } finally {
    await ctxA.close();
    await ctxB.close();
    // Clean up: every booking this test created (by code, one at a time) and its
    // Gigs calendar event, also when the pages never reported a code.
    for (const { code } of await bookingsCreatedByThisTest(startedAt)) if (!codes.includes(code)) codes.push(code);
    for (const code of codes) {
      const booking = await findBooking(code);
      const result = await deleteBookingByCode(code);
      expect(result.found).toBe(true);
      expect(result.eventsDeleted).toBe(1);
      if (booking) expect(await appEventsFor(booking.id, await gigsCalendarId())).toEqual([]);
      expect(await findBooking(code)).toBeNull();
    }
  }
});
