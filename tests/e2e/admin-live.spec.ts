// Milestone 6, "done when": Accept confirms the calendar event; Decline deletes
// it and the slot is offered again. Also Change time and Cancel from the Gigs
// page, the emails each step sends, and sign-out.
//
// Uses the REAL site, database and Gigs calendar (never a blocking calendar).
// Emails are not sent: the test server records them in the outbox and this
// test reads them there, so the clients can be made-up example.com addresses.
// The admin signs in with a link made by Supabase's admin API (no email).
// Everything the test creates is deleted at the end, also when a check fails.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { DateTime } from "luxon";
import { calendarApi } from "../../lib/calendar";
import { adminDb, appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, ADMIN_EMAILS, DEPLOYED, expectNoAxeViolations, freeDate, outboxEmails, signInAsAdmin } from "./helpers";

const ZONE = "Europe/Skopje";
const MONTHS_AHEAD = 4; // booking-live.spec.ts uses 3; the two may run at the same time
const TEST_NAME = "Admin e2e test";
const CLIENT_A = "e2e-admin-client-a@example.com";
const CLIENT_B = "e2e-admin-client-b@example.com";

test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.skip(DEPLOYED, "Against a deployed site this would send real emails; see npm run test:e2e:real-email");
test.setTimeout(240_000);

async function book(request: APIRequestContext, start: string, who: "A" | "B", email: string): Promise<string> {
  const res = await request.post("/api/bookings", {
    data: {
      acts: ["piano"],
      hours: 1,
      start,
      clientName: `${TEST_NAME} ${who} (deleted after the test)`,
      email,
      phone: "070000000",
      eventType: "Automated test",
      venueName: "Test venue",
      venueAddress: "Test address",
      locale: who === "A" ? "en" : "mk",
      consent: true,
      website: "",
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { code: string }).code;
}

async function event(eventId: string) {
  try {
    return (await calendarApi().events.get({ calendarId: await gigsCalendarId(), eventId })).data;
  } catch (error) {
    const status = (error as { status?: number; code?: number }).status ?? (error as { code?: number }).code;
    if (status === 404 || status === 410) return null;
    throw error;
  }
}

async function bookingsCreatedByThisTest(since: string) {
  const { data, error } = await adminDb()
    .from("bookings")
    .select("code")
    .gte("created_at", since)
    .in("email", [CLIENT_A, CLIENT_B])
    .like("client_name", `${TEST_NAME} %`);
  if (error) throw new Error(`Could not look up test bookings: ${error.message}`);
  return data ?? [];
}

test("the artist accepts, declines, moves and cancels requests; the Gigs calendar and emails follow", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Books real slots, so it runs once (desktop project)");
  const startedAt = new Date(Date.now() - 5_000).toISOString();
  const codes: string[] = [];

  try {
    // Two 1-hour piano requests on a free day four months ahead, at least 3 hours apart.
    const month = DateTime.now().setZone(ZONE).plus({ months: MONTHS_AHEAD }).toFormat("yyyy-MM");
    const { date, slots } = await freeDate(request, month, { hours: 1, acts: "piano" }, 8);
    const slotA = slots[0];
    const slotB = slots.find((s) => new Date(s.start).getTime() >= new Date(slotA.start).getTime() + 3 * 3_600_000);
    expect(slotB, "a second free start 3 hours after the first").toBeTruthy();
    const codeA = await book(request, slotA.start, "A", CLIENT_A);
    codes.push(codeA);
    const codeB = await book(request, slotB!.start, "B", CLIENT_B);
    codes.push(codeB);
    test.info().annotations.push({ type: "bookings", description: `${date}: A ${codeA} ${slotA.label}, B ${codeB} ${slotB!.label}` });

    const a0 = (await findBooking(codeA))!;
    const b0 = (await findBooking(codeB))!;
    expect((await event(a0.google_event_id!))!.status).toBe("tentative");
    expect((await event(b0.google_event_id!))!.summary).toBe("PENDING · Пијано · Automated test");

    // --- Sign in and open the requests ---------------------------------------
    await signInAsAdmin(page);
    const cardA = page.locator(`[data-testid="request-card"][data-code="${codeA}"]`);
    const cardB = page.locator(`[data-testid="request-card"][data-code="${codeB}"]`);
    await expect(cardA).toBeVisible({ timeout: 30_000 });
    await expect(cardA).toContainText("Чека одговор");
    await expect(cardA).toContainText(CLIENT_A);
    await expectNoAxeViolations(page);
    // The admin address is never on the page (the test clients use other addresses).
    expect((await page.content()).toLowerCase()).not.toContain(ADMIN_EMAIL.toLowerCase());

    // --- Accept A: the event becomes confirmed, without "PENDING · " --------------
    await cardA.getByLabel("Порака до клиентот (не е задолжително)").fill("See you there!");
    await cardA.getByRole("button", { name: "Прифати" }).click();
    await expect(cardA).toContainText("Прифатено", { timeout: 30_000 });
    await expect(cardA.getByRole("button", { name: "Прифати" })).toHaveCount(0);
    const a1 = (await findBooking(codeA))!;
    expect(a1.status).toBe("accepted");
    expect(a1.calendar_sync_failed).toBe(false);
    const confirmed = (await event(a1.google_event_id!))!;
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.summary).toBe("Пијано · Automated test");
    expect(confirmed.extendedProperties?.private?.bookingId).toBe(a1.id);

    // --- The client's status page now says "accepted" (plan section 16) ---------------
    const statusPage = await page.context().newPage();
    await statusPage.goto(`/en/booking/${codeA}`);
    await expect(statusPage.getByRole("heading", { level: 1 })).toHaveText("Booking confirmed");
    await expect(statusPage.getByTestId("status-pill")).toHaveText("Confirmed");
    await expect(statusPage.getByTestId("booking-code")).toHaveText(codeA);
    await expect(statusPage.getByText("See you there!")).toBeVisible();
    await expect(statusPage.getByTestId("email-used")).toContainText(CLIENT_A);
    await expectNoAxeViolations(statusPage);
    await statusPage.close();

    // --- Decline B: the event is deleted and the slot is offered again ----------
    await cardB.getByRole("button", { name: "Одбиј" }).click();
    await expect(cardB).toContainText("Одбиено", { timeout: 30_000 });
    const b1 = (await findBooking(codeB))!;
    expect(b1.status).toBe("declined");
    expect(b1.google_event_id).toBeNull();
    const gone = await event(b0.google_event_id!);
    expect(gone === null || gone.status === "cancelled").toBe(true);
    expect(await appEventsFor(b1.id, await gigsCalendarId())).toEqual([]);
    const again = await request.get(`/api/availability?date=${date}&hours=1&acts=piano`);
    expect(((await again.json()) as { slots: { start: string }[] }).slots.map((s) => s.start)).toContain(slotB!.start);

    // --- Change time: move A to B's old time on the Gigs page --------------------
    await page.getByRole("link", { name: "Свирки" }).click();
    const rowA = page.locator(`[data-testid="gig-row"][data-code="${codeA}"]`);
    await expect(rowA).toBeVisible({ timeout: 30_000 });
    await expect(rowA).toContainText("Во календарот");
    await expectNoAxeViolations(page);
    await rowA.getByRole("button", { name: "Промени време" }).click();
    const move = page.getByRole("dialog", { name: `Ново време за ${codeA}` });
    const newLocal = DateTime.fromISO(slotB!.start).setZone(ZONE);
    await move.getByLabel("Датум").fill(newLocal.toISODate()!);
    await move.getByLabel("Почеток").fill(newLocal.toFormat("HH:mm"));
    await move.getByLabel("Траење (часови)").fill("1");
    await move.getByRole("button", { name: "Зачувај" }).click();
    await expect(move).toBeHidden({ timeout: 30_000 });
    await expect(rowA).toContainText(slotB!.label, { timeout: 30_000 });
    const a2 = (await findBooking(codeA))!;
    expect(new Date(a2.starts_at).getTime()).toBe(new Date(slotB!.start).getTime());
    const moved = (await event(a2.google_event_id!))!;
    expect(new Date(moved.start!.dateTime!).getTime()).toBe(new Date(slotB!.start).getTime());
    expect(new Date(moved.end!.dateTime!).getTime()).toBe(new Date(slotB!.end).getTime());

    // --- Cancel A: the event is deleted --------------------------------------------
    await rowA.getByRole("button", { name: "Откажи" }).click();
    const cancel = page.getByRole("dialog", { name: `Откажи ја свирката ${codeA}` });
    await cancel.getByLabel("Порака до клиентот (не е задолжително)").fill("The venue closed.");
    await cancel.getByRole("button", { name: "Откажи ја свирката" }).click();
    await expect(rowA).toHaveCount(0, { timeout: 30_000 });
    const a3 = (await findBooking(codeA))!;
    expect(a3.status).toBe("cancelled");
    expect(await appEventsFor(a3.id, await gigsCalendarId())).toEqual([]);

    // --- The emails each step sent (recorded, not delivered) ------------------------
    const toA = await outboxEmails(startedAt, (m) => m.to === CLIENT_A, 4);
    expect(toA.map((m) => m.subject.split(" · ")[0])).toEqual([
      "Your request has been received",
      "Your booking is confirmed",
      "New time for your booking",
      "Your booking was cancelled",
    ]);
    expect(toA[1].text).toContain("Message from the artist: See you there!");
    expect(toA[1].text).toContain(`/en/booking/${codeA}`);
    expect(toA[2].text).toContain(`Previous time: `);
    expect(toA[2].text).toContain(slotA.label);
    expect(toA[2].text).toContain(slotB!.label);
    expect(toA[3].text).toContain("The venue closed.");
    const toB = await outboxEmails(startedAt, (m) => m.to === CLIENT_B, 2);
    expect(toB.map((m) => m.subject.split(" · ")[0])).toEqual(["Вашето барање е примено", "Вашето барање не е прифатено"]);
    // Every ADMIN_EMAIL address gets each new request (one email each).
    for (const admin of ADMIN_EMAILS) {
      const toAdmin = await outboxEmails(startedAt, (m) => m.to === admin && (m.text.includes(codeA) || m.text.includes(codeB)), 2);
      for (const m of toAdmin) expect(m.subject).toMatch(/^Ново барање: Пијано · /);
    }

    // --- Sign out: the session no longer works, even with the old cookie --------------
    const before = (await page.context().cookies()).find((c) => c.name === "gb_admin_access")!;
    await page.getByRole("button", { name: "Одјава" }).click();
    await expect(page).toHaveURL(/\/admin\/login$/);
    expect((await page.request.get("/api/admin/bookings")).status()).toBe(401);
    const replay = await request.get("/api/admin/bookings", { headers: { cookie: `gb_admin_access=${before.value}` } });
    expect(replay.status()).toBe(401);
  } finally {
    for (const { code } of await bookingsCreatedByThisTest(startedAt)) if (!codes.includes(code)) codes.push(code);
    for (const code of codes) {
      const booking = await findBooking(code);
      await deleteBookingByCode(code);
      if (booking) expect(await appEventsFor(booking.id, await gigsCalendarId())).toEqual([]);
      expect(await findBooking(code)).toBeNull();
    }
  }
});
