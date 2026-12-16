// Milestone 13, "done when": a client moves and then cancels an accepted gig
// through the emailed link, and the Gigs calendar follows each step (plan
// section 24). Also: the status page's "Cancel or change", the link email,
// the artist's emails, admin's history and "client changes" list, a used
// link refused, and accessibility of the status and manage pages.
//
// Uses the REAL site, database and Gigs calendar, seven months ahead (the
// other live tests use months 3 to 6). Never writes to a blocking calendar.
// Emails are recorded in the outbox, not sent. The gig the test creates and
// its calendar event are deleted at the end, also when a check fails.
import { devices, expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { DateTime } from "luxon";
import { calendarApi } from "../../lib/calendar";
import { adminDb, appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, ADMIN_EMAILS, DEPLOYED, expectNoAxeViolations, freeDate, outboxEmails, signInAsAdmin, takeTurn, type OutboxEmail } from "./helpers";

const ZONE = "Europe/Skopje";
const MONTHS_AHEAD = 7;
const TEST_NAME = "Client change e2e test";
const CLIENT = "e2e-client-change@example.com";

test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.skip(DEPLOYED, "Against a deployed site this would send real emails");
test.setTimeout(240_000);

async function slotsOn(request: APIRequestContext, date: string, hours = 2): Promise<string[]> {
  const res = await request.get(`/api/availability?date=${date}&hours=${hours}&acts=piano`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { slots: { start: string }[] }).slots.map((s) => s.start);
}

/** The path and query of the manage link in an email (APP_URL may differ from the test server's address). */
function managePath(mail: OutboxEmail): string {
  const url = /https?:\/\/\S+\/manage\?token=[A-Za-z0-9_-]{43}/.exec(mail.text)?.[0];
  expect(url, "a manage link in the email").toBeTruthy();
  const u = new URL(url!);
  return `${u.pathname}${u.search}`;
}

/** No sideways scrolling at phone width. */
async function expectFitsWidth(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, "page width").toBeLessThanOrEqual(width);
}

async function testGigs(since: string) {
  const { data, error } = await adminDb().from("bookings").select("code").gte("created_at", since).like("client_name", `${TEST_NAME}%`);
  if (error) throw new Error(`Could not look up test gigs: ${error.message}`);
  return (data ?? []).map((r) => String(r.code));
}

test("a client moves, then cancels, an accepted gig through the emailed link; the Gigs calendar follows", async ({ page, browser, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Writes to the real calendar, so it runs once (desktop project)");
  // It moves and deletes a Gigs calendar event, which an hourly job run by another live test may be comparing.
  const release = await takeTurn("hourly-job");
  const startedAt = new Date(Date.now() - 5_000).toISOString();
  // The client, on a phone, with no admin session.
  const client = await browser.newContext({ ...devices["Pixel 7"] });

  try {
    // --- An accepted gig seven months ahead (added in admin) ------------------------
    const month = DateTime.now().setZone(ZONE).plus({ months: MONTHS_AHEAD }).toFormat("yyyy-MM");
    const { date, slots } = await freeDate(request, month, { hours: 2, acts: "piano" }, 12);
    const slot = slots.find((s) => s.label.startsWith("20:00")) ?? slots[Math.floor(slots.length / 2)];
    test.info().annotations.push({ type: "gig", description: `${date} ${slot.label}` });

    await signInAsAdmin(page);
    const added = await page.request.post("/api/admin/bookings", {
      data: {
        acts: ["piano"],
        start: slot.start,
        hours: 2,
        clientName: `${TEST_NAME} (deleted after the test)`,
        email: CLIENT,
        phone: "+389 70 000 000",
        eventType: "Automated test",
        venueName: "Test venue",
        locale: "en",
      },
    });
    expect(added.status()).toBe(201);
    const code = ((await added.json()) as { booking: { code: string } }).booking.code;
    const booking = (await findBooking(code))!;
    expect(booking.status).toBe("accepted");
    expect(booking.google_event_id).toBeTruthy();
    const eventId = booking.google_event_id!;

    // --- The status page: "Cancel or change" emails a link --------------------------------
    const status = await client.newPage();
    await status.goto(`/en/booking/${code}`);
    const change = status.getByTestId("change-request");
    await expect(change).toContainText("You can cancel this booking, or move it to another free time, online until");
    await expectNoAxeViolations(status);
    await expectFitsWidth(status);
    await change.getByRole("button", { name: "Cancel or change" }).click();
    await expect(status.getByTestId("change-link-sent")).toContainText(`We have emailed a link to ${CLIENT}`);

    const [linkMail] = await outboxEmails(startedAt, (m) => m.to === CLIENT && m.subject.startsWith("Your link to change the booking"), 1);
    const firstLink = managePath(linkMail);
    expect(firstLink).toMatch(new RegExp(`^/en/booking/${code}/manage\\?token=`));

    // --- The manage page: move the gig to another free time ---------------------------------
    const manage = await client.newPage();
    await manage.goto(firstLink);
    await expect(manage.getByRole("heading", { level: 1, name: "Cancel or change" })).toBeVisible();
    await expect(manage.getByTestId("manage-current")).toContainText(slot.label);
    await expect(manage.getByTestId("manage-last-day")).toBeVisible();
    await expect(manage.getByTestId("month-calendar")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await expectNoAxeViolations(manage);
    await expectFitsWidth(manage);

    // A free date other than the gig's own, from the same free times the page shows.
    const token = new URL(firstLink, "http://x").searchParams.get("token")!;
    const free = await client.request.get(`/api/bookings/${code}/reschedule-availability?token=${token}&month=${month}`);
    expect(free.status()).toBe(200);
    const newDate = Object.entries(((await free.json()) as { dates: Record<string, boolean> }).dates).find(([d, ok]) => ok && d !== date)?.[0];
    expect(newDate, "another free date in the month").toBeTruthy();
    await manage.locator(`button[data-date="${newDate}"]`).click();
    const slotButtons = manage.getByTestId("slots").locator("button");
    await expect(slotButtons.first()).toBeVisible({ timeout: 30_000 });
    const newStart = (await slotButtons.first().getAttribute("data-start"))!;
    await slotButtons.first().click();
    await manage.getByTestId("reschedule-confirm").click();
    await expect(manage.getByTestId("manage-done")).toContainText("Your booking has been moved.", { timeout: 30_000 });

    // The booking, the same calendar event and the public times all follow.
    const moved = (await findBooking(code))!;
    expect(new Date(moved.starts_at).getTime()).toBe(new Date(newStart).getTime());
    expect(moved.google_event_id).toBe(eventId);
    const event = (await calendarApi().events.get({ calendarId: await gigsCalendarId(), eventId })).data;
    expect(new Date(event.start!.dateTime!).getTime()).toBe(new Date(newStart).getTime());
    expect(await slotsOn(request, date)).toContain(slot.start);
    expect(await slotsOn(request, newDate!)).not.toContain(newStart);

    // The client's email, and one to every ADMIN_EMAIL address.
    const movedMails = await outboxEmails(
      startedAt,
      (m) =>
        (m.to === CLIENT && m.subject.startsWith("New time for your booking")) ||
        (ADMIN_EMAILS.includes(m.to) && m.subject.startsWith("Клиентот ја премести свирката")),
      1 + ADMIN_EMAILS.length,
    );
    expect(movedMails.find((m) => m.to === CLIENT)!.text).toContain("As you asked, your booking has moved to a new time.");
    for (const admin of ADMIN_EMAILS) expect(movedMails.filter((m) => m.to === admin)).toHaveLength(1);

    // The used link no longer works.
    await manage.goto(firstLink);
    await expect(manage.getByTestId("manage-invalid")).toContainText("This link no longer works");

    // Admin: the gig shows who moved it, and the recent client changes list it.
    await page.goto("/admin/gigs");
    const row = page.locator(`[data-testid="gig-row"][data-code="${code}"]`);
    await expect(row.getByTestId("booking-history")).toContainText("клиентот ја премести", { timeout: 30_000 });
    await expect(page.getByTestId("client-changes").locator(`[data-code="${code}"]`)).toBeVisible();

    // --- A new link, then cancel with a reason -------------------------------------------------
    await status.goto(`/en/booking/${code}`);
    await status.getByTestId("change-request").getByRole("button", { name: "Cancel or change" }).click();
    await expect(status.getByTestId("change-link-sent")).toBeVisible();
    const links = await outboxEmails(startedAt, (m) => m.to === CLIENT && m.subject.startsWith("Your link to change the booking"), 2);
    const secondLink = managePath(links.at(-1)!);
    expect(secondLink).not.toBe(firstLink);

    await manage.goto(secondLink);
    const cancel = manage.getByTestId("cancel-section");
    await cancel.getByTestId("cancel-reason").fill("E2E test: plans changed");
    await cancel.getByRole("button", { name: "Cancel the booking" }).click();
    const dialog = manage.getByRole("dialog", { name: "Cancel this booking?" });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(manage);
    await dialog.getByRole("button", { name: "Yes, cancel it" }).click();
    await expect(manage.getByTestId("manage-done")).toContainText("The booking was cancelled at your request.", { timeout: 30_000 });

    const cancelled = (await findBooking(code))!;
    expect(cancelled.status).toBe("cancelled");
    expect(await appEventsFor(cancelled.id, await gigsCalendarId())).toEqual([]);
    expect(await slotsOn(request, newDate!)).toContain(newStart);
    const { data: stored } = await adminDb().from("bookings").select("cancelled_by, cancel_reason").eq("code", code).single();
    expect(stored).toEqual({ cancelled_by: "client", cancel_reason: "E2E test: plans changed" });
    for (const admin of ADMIN_EMAILS) {
      const [artistMail] = await outboxEmails(startedAt, (m) => m.to === admin && m.subject.startsWith("Клиентот откажа"), 1);
      expect(artistMail.text).toContain("E2E test: plans changed");
    }

    // The status page says the client cancelled, and offers no more changes.
    await status.goto(`/en/booking/${code}`);
    await expect(status.getByRole("heading", { level: 1 })).toHaveText("You cancelled this booking");
    await expect(status.getByTestId("change-request")).toHaveCount(0);
  } finally {
    release();
    await client.close();
    for (const code of await testGigs(startedAt)) {
      const b = await findBooking(code);
      await deleteBookingByCode(code);
      if (b) expect(await appEventsFor(b.id, await gigsCalendarId())).toEqual([]);
      expect(await findBooking(code)).toBeNull();
    }
  }
});
