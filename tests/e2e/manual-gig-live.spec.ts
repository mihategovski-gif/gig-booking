// Milestone 9, "done when": a manual gig blocks its slot publicly and appears
// on the Gigs calendar; a blocked period removes its dates from the public
// calendar. Also edge case 13 (a second gig over the first is refused, naming
// it) and edge case 15 (a block over the gig is saved with a warning listing
// it; the gig is unchanged), through the admin screens.
//
// Uses the REAL site, database and Gigs calendar, six months ahead (the other
// live tests use months 3 to 5). Never writes to a blocking calendar; the
// block is never written to Google (checked). Emails are recorded in the
// outbox, not sent. Everything the test creates (the gig, its calendar event
// and the block) is deleted at the end, also when a check fails.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { DateTime } from "luxon";
import { BOOKING_ID_PROPERTY, calendarApi } from "../../lib/calendar";
import { adminDb, appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, DEPLOYED, expectNoAxeViolations, freeDate, outboxEmails, signInAsAdmin, takeTurn } from "./helpers";

const ZONE = "Europe/Skopje";
const MONTHS_AHEAD = 6;
const TEST_NAME = "Manual gig e2e test";
const BLOCK_NOTE = "E2E test block (deleted after the test)";
const CLIENT = "e2e-manual-gig@example.com";

test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.skip(DEPLOYED, "Against a deployed site this would send real emails");
test.setTimeout(240_000);

async function slotsOn(request: APIRequestContext, date: string, hours = 2): Promise<string[]> {
  const res = await request.get(`/api/availability?date=${date}&hours=${hours}&acts=piano`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { slots: { start: string }[] }).slots.map((s) => s.start);
}

async function dateFree(request: APIRequestContext, date: string): Promise<boolean> {
  const res = await request.get(`/api/availability?month=${date.slice(0, 7)}&hours=2&acts=piano`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { dates: Record<string, boolean> }).dates[date];
}

/** Every event on the Gigs calendar during the local day `date` (read only). */
async function gigsEventsOn(date: string) {
  const day = DateTime.fromISO(date, { zone: ZONE });
  const res = await calendarApi().events.list({
    calendarId: await gigsCalendarId(),
    timeMin: day.toUTC().toISO()!,
    timeMax: day.plus({ days: 1 }).toUTC().toISO()!,
    singleEvents: true,
    showDeleted: false,
    maxResults: 100,
  });
  return (res.data.items ?? []).map((e) => ({ id: e.id, summary: e.summary, start: e.start, end: e.end, updated: e.updated }));
}

async function testBlocks(since: string) {
  const { data, error } = await adminDb().from("blocked_periods").select("id").eq("note", BLOCK_NOTE).gte("created_at", since);
  if (error) throw new Error(`Could not look up test blocks: ${error.message}`);
  return (data ?? []).map((r) => String(r.id));
}

async function testGigs(since: string) {
  const { data, error } = await adminDb().from("bookings").select("code").gte("created_at", since).like("client_name", `${TEST_NAME}%`);
  if (error) throw new Error(`Could not look up test gigs: ${error.message}`);
  return (data ?? []).map((r) => String(r.code));
}

test("the artist adds a gig and blocks a date; the public calendar and the Gigs calendar follow", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Writes to the real calendar, so it runs once (desktop project)");
  // It checks the gig's calendar state, which an hourly job run by another live test may be comparing at the same moment.
  const release = await takeTurn("hourly-job");
  const startedAt = new Date(Date.now() - 5_000).toISOString();

  try {
    // A free day six months ahead with plenty of free 2-hour piano starts.
    const month = DateTime.now().setZone(ZONE).plus({ months: MONTHS_AHEAD }).toFormat("yyyy-MM");
    const { date, slots } = await freeDate(request, month, { hours: 2, acts: "piano" }, 12);
    const slot = slots.find((s) => s.label.startsWith("20:00")) ?? slots[Math.floor(slots.length / 2)];
    const start = DateTime.fromISO(slot.start).setZone(ZONE);
    test.info().annotations.push({ type: "gig", description: `${date} ${slot.label}` });
    const eventsBefore = await gigsEventsOn(date);

    // --- Add the gig in admin, Gigs ----------------------------------------------
    await signInAsAdmin(page);
    await page.getByRole("link", { name: "Свирки" }).click();
    await page.getByRole("button", { name: "Додај свирка" }).click();
    const dialog = page.getByRole("dialog", { name: "Додај свирка" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Пијано", { exact: true }).check();
    await dialog.getByLabel("Датум", { exact: true }).fill(date);
    await dialog.getByLabel("Почеток", { exact: true }).fill(start.toFormat("HH:mm"));
    await dialog.getByLabel("Траење (часови)", { exact: true }).fill("2");
    await dialog.getByLabel("Име на клиентот", { exact: true }).fill(`${TEST_NAME} (deleted after the test)`);
    await dialog.getByLabel("Вид на настан", { exact: true }).fill("Automated test");
    await dialog.getByLabel("Место", { exact: true }).fill("Test venue");
    const confirm = dialog.getByLabel("Испрати потврда до клиентот по е-пошта");
    await expect(confirm).toBeDisabled(); // no email yet
    await dialog.getByLabel("Е-пошта на клиентот (не е задолжително)", { exact: true }).fill(CLIENT);
    await dialog.getByLabel("Англиски", { exact: true }).check();
    await confirm.check();
    await expectNoAxeViolations(page);
    await dialog.getByRole("button", { name: "Додај ја свирката" }).click();

    const added = page.getByTestId("gig-added");
    await expect(added).toBeVisible({ timeout: 30_000 });
    const code = /Свирката ([A-Z0-9]{10}) е додадена/.exec((await added.textContent()) ?? "")?.[1];
    expect(code, "the new gig's code").toBeTruthy();
    const row = page.locator(`[data-testid="gig-row"][data-code="${code}"]`);
    await expect(row).toContainText("Рачно додадена", { timeout: 30_000 });
    await expect(row).toContainText(slot.label);
    await expect(row).toContainText("Во календарот");

    // Stored as an accepted manual booking with a confirmed Gigs calendar event.
    const booking = (await findBooking(code!))!;
    expect(booking.source).toBe("manual");
    expect(booking.status).toBe("accepted");
    expect(booking.calendar_sync_failed).toBe(false);
    const event = (await calendarApi().events.get({ calendarId: await gigsCalendarId(), eventId: booking.google_event_id! })).data;
    expect(event.status).toBe("confirmed");
    expect(event.summary).toBe("Пијано · Automated test");
    expect(event.extendedProperties?.private?.[BOOKING_ID_PROPERTY]).toBe(booking.id);
    expect(new Date(event.start!.dateTime!).getTime()).toBe(start.toMillis());

    // --- Done when, part 1: the slot is no longer offered publicly ----------------
    const offered = await slotsOn(request, date);
    expect(offered).not.toContain(slot.start);
    expect(await dateFree(request, date), "the rest of the day is still free").toBe(true);

    // The client's confirmation, recorded in the outbox.
    const [mail] = await outboxEmails(startedAt, (m) => m.to === CLIENT, 1);
    expect(mail.subject).toMatch(/^Your booking is confirmed · /);
    expect(mail.text).toContain(`Booking code: ${code}`);
    expect(mail.text).toContain(`/en/booking/${code}`);

    // The status page works as for any booking.
    const status = await page.context().newPage();
    await status.goto(`/en/booking/${code}`);
    await expect(status.getByTestId("status-pill")).toHaveText("Confirmed");
    await status.close();

    // --- Edge case 13: a second gig over the first is refused, naming it -----------
    await page.getByRole("button", { name: "Додај свирка" }).click();
    await dialog.getByLabel("Пијано", { exact: true }).check();
    await dialog.getByLabel("Датум", { exact: true }).fill(date);
    await dialog.getByLabel("Почеток", { exact: true }).fill(start.plus({ minutes: 30 }).toFormat("HH:mm"));
    await dialog.getByLabel("Траење (часови)", { exact: true }).fill("1");
    await dialog.getByLabel("Име на клиентот", { exact: true }).fill(`${TEST_NAME} clash (never stored)`);
    await dialog.getByLabel("Вид на настан", { exact: true }).fill("Automated test");
    await dialog.getByLabel("Место", { exact: true }).fill("Test venue");
    await dialog.getByRole("button", { name: "Додај ја свирката" }).click();
    await expect(dialog.getByRole("alert")).toContainText(`резервацијата ${code}`, { timeout: 30_000 });
    await expect(dialog.getByRole("button", { name: "Додај сепак" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Назад" }).click();
    expect(await testGigs(startedAt)).toEqual([code]);

    // --- Block the gig's whole day (edge case 15) -----------------------------------
    await page.getByRole("link", { name: "Блокирани датуми" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Блокирани датуми" })).toBeVisible();
    await page.getByRole("button", { name: "Додај блок" }).click();
    const blockDialog = page.getByRole("dialog", { name: "Нов блок" });
    await blockDialog.getByLabel("Од датум", { exact: true }).fill(date);
    await blockDialog.getByLabel("До датум (вклучително)", { exact: true }).fill(date);
    await expect(blockDialog.getByLabel("Цели денови", { exact: true })).toBeChecked();
    await blockDialog.getByLabel("Белешка (само за вас, не е задолжително)", { exact: true }).fill(BLOCK_NOTE);
    await expectNoAxeViolations(page);
    await blockDialog.getByRole("button", { name: "Зачувај" }).click();
    await expect(blockDialog).toBeHidden({ timeout: 30_000 });

    const blockRow = page.locator('[data-testid="block-row"]').filter({ hasText: BLOCK_NOTE });
    await expect(blockRow).toContainText("цели денови", { timeout: 30_000 });
    // The warning lists the gig; the gig itself is unchanged.
    await expect(blockRow.getByTestId("block-overlap")).toContainText(code!);
    await expectNoAxeViolations(page);
    const after = (await findBooking(code!))!;
    expect(after).toEqual(booking);
    const [blockId] = await testBlocks(startedAt);
    expect(blockId).toBeTruthy();

    // --- Done when, part 2: the blocked day is gone from the public calendar ------------
    expect(await dateFree(request, date)).toBe(false);
    expect(await slotsOn(request, date)).toEqual([]);
    // Never written to Google: the day's Gigs calendar events are the gig's and whatever was there before.
    const eventsNow = await gigsEventsOn(date);
    expect(eventsNow.map((e) => e.id).sort()).toEqual([...eventsBefore.map((e) => e.id), booking.google_event_id].sort());

    // --- Edit: only 10:00–12:00 is blocked now; the afternoon is free again --------------
    await blockRow.getByRole("button", { name: "Измени" }).click();
    const editDialog = page.getByRole("dialog", { name: "Измени го блокот" });
    await editDialog.getByLabel("Цели денови", { exact: true }).uncheck();
    await editDialog.getByLabel("Почеток (на првиот ден)", { exact: true }).fill("10:00");
    await editDialog.getByLabel("Крај (на последниот ден)", { exact: true }).fill("12:00");
    await editDialog.getByRole("button", { name: "Зачувај" }).click();
    await expect(editDialog).toBeHidden({ timeout: 30_000 });
    await expect(blockRow).toContainText("10:00 – 12:00", { timeout: 30_000 });
    await expect(blockRow.getByTestId("block-overlap")).toHaveCount(0);
    const afterEdit = await slotsOn(request, date);
    const localStart = (s: string) => DateTime.fromISO(s).setZone(ZONE).toFormat("HH:mm");
    expect(afterEdit.map(localStart)).not.toContain("10:00");
    expect(afterEdit.map(localStart)).not.toContain("11:30");
    expect(afterEdit.map(localStart)).toContain("12:30"); // piano setup from 12:00
    expect(await dateFree(request, date)).toBe(true);

    // --- Delete ---------------------------------------------------------------------
    await blockRow.getByRole("button", { name: "Избриши" }).click();
    await page.getByRole("dialog", { name: "Избриши го блокот" }).getByRole("button", { name: "Избриши го блокот" }).click();
    await expect(blockRow).toHaveCount(0, { timeout: 30_000 });
    expect(await testBlocks(startedAt)).toEqual([]);
    expect((await slotsOn(request, date)).map(localStart)).toContain("10:00");
    expect((await gigsEventsOn(date)).map((e) => e.id).sort()).toEqual(eventsNow.map((e) => e.id).sort());
  } finally {
    release();
    for (const id of await testBlocks(startedAt)) {
      const { error } = await adminDb().from("blocked_periods").delete().eq("id", id);
      if (error) throw new Error(`Could not delete test block: ${error.message}`);
    }
    expect(await testBlocks(startedAt)).toEqual([]);
    for (const code of await testGigs(startedAt)) {
      const b = await findBooking(code);
      await deleteBookingByCode(code);
      if (b) expect(await appEventsFor(b.id, await gigsCalendarId())).toEqual([]);
      expect(await findBooking(code)).toBeNull();
    }
  }
});
