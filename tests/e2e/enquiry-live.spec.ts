// Milestone 10, "done when": an enquiry for a full date reaches admin, emails
// both sides, holds no slot, and can be turned into a manual gig. Also edge
// case 17 through the real screens (no booking, no calendar event, no status
// page; the screen and both emails say it is a question) and the hourly job's
// task 6 on the real database.
//
// Uses the REAL site, database and Gigs calendar, seven months ahead (the other
// live tests use months 3 to 6). The date is made full with a whole-day block
// in the database (blocks are never written to Google). Never writes to a
// blocking calendar. Emails are recorded in the outbox, not sent. Everything
// the test creates (enquiries, the gig, its calendar event and the block) is
// deleted at the end, also when a check fails.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { DateTime } from "luxon";
import type { JobReport } from "../../lib/cron";
import { BOOKING_ID_PROPERTY, calendarApi } from "../../lib/calendar";
import { adminDb, appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, DEPLOYED, expectNoAxeViolations, freeDate, outboxEmails, readOutbox, signInAsAdmin, takeTurn } from "./helpers";

const ZONE = "Europe/Skopje";
const MONTHS_AHEAD = 7;
const NAME = "Enquiry e2e test";
const CLIENT = "e2e-enquiry@example.com";
const BLOCK_NOTE = "E2E enquiry test block (deleted after the test)";

test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.skip(DEPLOYED, "Needs the test server's outbox and CRON_SECRET");
test.setTimeout(300_000);

async function monthMap(request: APIRequestContext, month: string): Promise<Record<string, boolean>> {
  const res = await request.get(`/api/availability?month=${month}&hours=2&acts=piano`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { dates: Record<string, boolean> }).dates;
}

async function slotsOn(request: APIRequestContext, date: string): Promise<string[]> {
  const res = await request.get(`/api/availability?date=${date}&hours=2&acts=piano`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { slots: { start: string }[] }).slots.map((s) => s.start);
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
  return (res.data.items ?? []).map((e) => String(e.id)).sort();
}

async function testEnquiries() {
  const { data, error } = await adminDb().from("enquiries").select("*").eq("email", CLIENT).order("created_at");
  if (error) throw new Error(`Could not look up test enquiries: ${error.message}`);
  return data ?? [];
}

async function testBookings(since: string) {
  const { data, error } = await adminDb()
    .from("bookings")
    .select("code")
    .gte("created_at", since)
    .or(`client_name.like.${NAME}%,email.eq.${CLIENT}`);
  if (error) throw new Error(`Could not look up test bookings: ${error.message}`);
  return (data ?? []).map((r) => String(r.code));
}

async function testBlocks() {
  const { data, error } = await adminDb().from("blocked_periods").select("id").eq("note", BLOCK_NOTE);
  if (error) throw new Error(`Could not look up test blocks: ${error.message}`);
  return (data ?? []).map((r) => String(r.id));
}

async function runJob(request: APIRequestContext): Promise<JobReport> {
  const res = await request.post("/api/cron/hourly", { headers: { Authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
  const body = await res.json();
  expect(res.status(), JSON.stringify(body)).toBe(200);
  return body as JobReport;
}

test("an enquiry for a full date reaches admin, emails both sides, holds no slot and becomes a manual gig", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Uses the real database and Gigs calendar, so it runs once (desktop project)");
  // The hourly job runs at the end: one at a time with the other tests that run it.
  const release = await takeTurn("hourly-job");
  const startedAt = new Date(Date.now() - 5_000).toISOString();
  let date = "";
  let eventsBefore: string[] = [];

  try {
    // --- A date seven months ahead with no free slot ----------------------------------
    const now = DateTime.now().setZone(ZONE);
    const target = now.plus({ months: MONTHS_AHEAD });
    const month = target.toFormat("yyyy-MM");
    // 20:00 must be free too: the gig added from the enquiry later starts then, and
    // another test's gig (or a real one) at that time would be refused, not warned about.
    ({ date } = await freeDate(request, month, { hours: 2, acts: "piano" }, 8, (slots) => slots.some((s) => s.label.startsWith("20:00"))));
    test.info().annotations.push({ type: "date", description: date });
    eventsBefore = await gigsEventsOn(date);

    // The artist has blocked the whole day (as in admin, Blocked dates; never written to Google).
    const day = DateTime.fromISO(date, { zone: ZONE });
    const block = await adminDb()
      .from("blocked_periods")
      .insert({ starts_at: day.toUTC().toISO(), ends_at: day.plus({ days: 1 }).toUTC().toISO(), note: BLOCK_NOTE });
    if (block.error) throw new Error(`Could not add the test block: ${block.error.message}`);
    expect(await slotsOn(request, date)).toEqual([]);
    const monthBefore = await monthMap(request, month);
    expect(monthBefore[date]).toBe(false);

    // --- The client finds no free slot and asks anyway -------------------------------------
    await page.goto("/en/book");
    const calendar = page.getByTestId("month-calendar");
    await expect(calendar).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    for (let i = 0; i < MONTHS_AHEAD; i++) await page.getByRole("button", { name: "Next month" }).click();
    await expect(page.locator("#month-title")).toHaveText(target.setLocale("en").toFormat("LLLL yyyy"));
    await expect(page.locator(`span[data-date="${date}"]`)).toHaveClass(/line-through/, { timeout: 30_000 });
    await expect(page.locator(`button[data-date="${date}"]`)).toHaveCount(0);

    await page.getByRole("button", { name: "Is your date not free? Ask anyway" }).click();
    const form = page.getByTestId("enquiry-form");
    await expect(form.getByRole("heading", { name: "Ask about a date" })).toBeFocused();
    await expect(form.getByTestId("enquiry-not-a-booking")).toHaveText(
      "This is a question, not a booking. Nothing is reserved and no time is held for you.",
    );
    // Length comes from the wizard. There is no act field: the enquiry is for piano (stored below).
    await expect(form.getByRole("checkbox", { name: "Piano" })).toHaveCount(0);
    await expect(form.getByLabel("Length (optional)")).toHaveValue("4");

    await form.getByLabel("Date you are asking about").fill(date);
    await form.getByLabel("Preferred start time (optional)").fill("20:00");
    await form.getByLabel("Full name", { exact: true }).fill(`${NAME} (deleted after the test)`);
    await form.getByLabel("Email", { exact: true }).fill(CLIENT);
    await form.getByLabel("Phone (optional)").fill("070 000 000");
    await form.getByLabel("Message (optional)").fill("A birthday dinner. Is that evening really full?");
    await form.getByRole("checkbox", { name: /I agree that my details are stored/ }).check();
    await expectNoAxeViolations(page);
    await form.getByRole("button", { name: "Send question" }).click();

    const sent = page.getByTestId("enquiry-sent");
    await expect(sent.getByRole("heading", { name: "Question sent" })).toBeFocused({ timeout: 30_000 });
    await expect(sent).toContainText("This is not a booking: nothing is reserved");
    await expect(sent).toContainText(CLIENT);
    await expectNoAxeViolations(page);
    // No status page: the client stays on the booking page.
    expect(new URL(page.url()).pathname).toBe("/en/book");

    // --- Stored as a new enquiry; no booking, no calendar event, availability unchanged ---
    const [stored] = await testEnquiries();
    expect(stored).toMatchObject({
      status: "new",
      desired_date: date,
      preferred_start: "20:00:00",
      act_ids: ["piano"],
      email: CLIENT,
      locale: "en",
      booking_id: null,
    });
    expect(Number(stored.hours)).toBe(4);
    expect(await testBookings(startedAt)).toEqual([]);
    expect(await monthMap(request, month)).toEqual(monthBefore);
    expect(await slotsOn(request, date)).toEqual([]);
    expect(await gigsEventsOn(date)).toEqual(eventsBefore);

    // --- Both emails, recorded in the outbox ----------------------------------------------------
    const [clientMail] = await outboxEmails(startedAt, (m) => m.to === CLIENT, 1);
    expect(clientMail.subject).toMatch(/^Your question about /);
    expect(clientMail.text).toContain("This is a question, not a booking: nothing is reserved and no time is held for you.");
    expect(clientMail.text).toContain("Act: Piano");
    expect(clientMail.text).not.toContain("/booking/");
    const [artistMail] = await outboxEmails(startedAt, (m) => m.to === ADMIN_EMAIL && m.subject.includes(NAME), 1);
    expect(artistMail.subject).toMatch(/^Ново прашање за /);
    expect(artistMail.text).toContain("Ова е прашање, а не барање за резервација");
    expect(artistMail.text).toContain(`/admin/enquiries#enquiry-${stored.id}`);

    // --- It reaches admin ------------------------------------------------------------------------
    await signInAsAdmin(page);
    const navLink = page.getByRole("link", { name: /^Прашања/ });
    await expect(navLink).toContainText(/\d/); // the number of new enquiries
    await navLink.click();
    await expect(page.getByRole("heading", { level: 1, name: "Прашања" })).toBeVisible();
    const card = page.getByTestId("enquiry-card").filter({ hasText: NAME });
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    await expect(card.getByTestId("enquiry-status")).toHaveText("Ново");
    await expect(card).toContainText(CLIENT);
    await expect(card).toContainText("A birthday dinner.");
    await expectNoAxeViolations(page);

    // --- Create gig: Add gig opens prefilled from the enquiry -------------------------------
    await card.getByRole("button", { name: "Направи свирка" }).click();
    const dialog = card.getByRole("dialog", { name: "Додај свирка" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Пијано", { exact: true })).toBeChecked();
    await expect(dialog.getByLabel("Датум", { exact: true })).toHaveValue(date);
    await expect(dialog.getByLabel("Почеток", { exact: true })).toHaveValue("20:00");
    await expect(dialog.getByLabel("Траење (часови)", { exact: true })).toHaveValue("4");
    await expect(dialog.getByLabel("Име на клиентот", { exact: true })).toHaveValue(`${NAME} (deleted after the test)`);
    await expect(dialog.getByLabel("Е-пошта на клиентот (не е задолжително)", { exact: true })).toHaveValue(CLIENT);
    await expect(dialog.getByLabel("Англиски", { exact: true })).toBeChecked();
    await dialog.getByLabel("Траење (часови)", { exact: true }).fill("2");
    await dialog.getByLabel("Вид на настан", { exact: true }).fill("Automated test");
    await dialog.getByLabel("Место", { exact: true }).fill("Test venue");
    await dialog.getByRole("button", { name: "Додај ја свирката" }).click();
    // The day is blocked: the warning offers "Add anyway".
    await expect(dialog.getByTestId("add-gig-conflict")).toBeVisible({ timeout: 30_000 });
    await expectNoAxeViolations(page);
    await dialog.getByRole("button", { name: "Додај сепак" }).click();

    await expect(card).toHaveAttribute("data-status", "answered", { timeout: 30_000 });
    await expect(card.getByTestId("enquiry-status")).toHaveText("Одговорено");
    const code = ((await card.getByTestId("enquiry-gig").textContent()) ?? "").trim();
    expect(code).toMatch(/^[A-Z0-9]{10}$/);
    await expect(card.getByRole("button", { name: "Направи свирка" })).toHaveCount(0);

    // A manual, accepted gig with a confirmed Gigs calendar event; the enquiry points at it.
    const gig = (await findBooking(code))!;
    expect(gig).toMatchObject({ source: "manual", status: "accepted", calendar_sync_failed: false });
    const [linked] = await testEnquiries();
    expect(linked).toMatchObject({ id: stored.id, status: "answered", booking_id: gig.id });
    const event = (await calendarApi().events.get({ calendarId: await gigsCalendarId(), eventId: gig.google_event_id! })).data;
    expect(event.status).toBe("confirmed");
    expect(event.summary).toBe("Пијано · Automated test");
    expect(event.extendedProperties?.private?.[BOOKING_ID_PROPERTY]).toBe(gig.id);
    expect(await gigsEventsOn(date)).toEqual([...eventsBefore, gig.google_event_id!].sort());
    await page.goto("/admin/gigs");
    await expect(page.locator(`[data-testid="gig-row"][data-code="${code}"]`)).toContainText("Рачно додадена", { timeout: 30_000 });
    // No confirmation was asked for: still only the one email to the client.
    expect(readOutbox(startedAt).filter((m) => m.to === CLIENT)).toHaveLength(1);

    // --- Close ------------------------------------------------------------------------------------
    await page.goto("/admin/enquiries");
    await card.getByRole("button", { name: "Затвори" }).click();
    await expect(card.getByTestId("enquiry-status")).toHaveText("Затворено", { timeout: 30_000 });
    expect((await testEnquiries())[0].status).toBe("closed");

    // --- Hourly job, task 6: old closed enquiries go, the rest stay; a second run deletes nothing --
    const thirteenMonthsAgo = now.minus({ months: 13 }).toUTC().toISO();
    const old = await adminDb()
      .from("enquiries")
      .insert([
        { desired_date: date, client_name: `${NAME} old closed`, email: CLIENT, locale: "mk", status: "closed", created_at: thirteenMonthsAgo },
        { desired_date: date, client_name: `${NAME} old answered`, email: CLIENT, locale: "mk", status: "answered", created_at: thirteenMonthsAgo },
      ])
      .select("id, client_name");
    if (old.error) throw new Error(`Could not add old test enquiries: ${old.error.message}`);
    const first = await runJob(request);
    if (!first.enquiryRetention.ok) throw new Error(`task 6 failed: ${first.enquiryRetention.error}`);
    expect(first.enquiryRetention.deleted).toBeGreaterThanOrEqual(1);
    expect((await testEnquiries()).map((e) => e.client_name).sort()).toEqual(
      [`${NAME} (deleted after the test)`, `${NAME} old answered`].sort(),
    );
    const second = await runJob(request);
    expect(second.enquiryRetention).toMatchObject({ ok: true, deleted: 0 });
    expect(await testEnquiries()).toHaveLength(2);
    expect(await findBooking(code)).toMatchObject({ status: "accepted" }); // the gig is not touched by task 6
  } finally {
    try {
      for (const e of await testEnquiries()) {
        const { error } = await adminDb().from("enquiries").delete().eq("id", e.id);
        if (error) throw new Error(`Could not delete a test enquiry: ${error.message}`);
      }
      expect(await testEnquiries()).toEqual([]);
      for (const code of await testBookings(startedAt)) {
        const b = await findBooking(code);
        await deleteBookingByCode(code);
        if (b) expect(await appEventsFor(b.id, await gigsCalendarId())).toEqual([]);
        expect(await findBooking(code)).toBeNull();
      }
      for (const id of await testBlocks()) {
        const { error } = await adminDb().from("blocked_periods").delete().eq("id", id);
        if (error) throw new Error(`Could not delete the test block: ${error.message}`);
      }
      expect(await testBlocks()).toEqual([]);
      if (date) expect(await gigsEventsOn(date)).toEqual(eventsBefore);
    } finally {
      release();
    }
  }
});
