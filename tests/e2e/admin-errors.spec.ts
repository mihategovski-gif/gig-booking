// Accessibility of the admin error messages (plan section 15: text contrast at
// least 4.5:1). They only appear after an action fails, so the other
// accessibility checks never saw them. This test makes each one appear and
// runs axe-core with it on screen:
//
//   Requests:  the "changed in Google" note on a card, and a failed Accept
//   Gigs:      Change time refused (with the busy times), Cancel refused
//   Reviews:   a failed Approve
//   Settings:  "not saved" with the server's list of problems
//   Enquiries: a failed Close
//
// The failures are made by answering the admin API calls in the browser
// (page.route), so no action reaches the server and nothing is changed.
// The cards need something to show: test rows are inserted directly into the
// REAL database (a request and a gig eight months ahead, a past gig with a
// review, an enquiry), with made-up example.com clients, no calendar events
// and no emails, and deleted at the end, also when a check fails.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { DateTime } from "luxon";
import { adminDb, deleteBookingByCode, findBooking } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, DEPLOYED, expectNoAxeViolations, signInAsAdmin, takeTurn } from "./helpers";

const ZONE = "Europe/Skopje";
const CLIENT = "e2e-a11y-errors@example.com";
const NAME = "A11y errors e2e test";

test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.skip(DEPLOYED, "Inserts test rows into the database behind the test server");
test.setTimeout(240_000);

const code = () => `E2EA11Y${randomBytes(2).toString("hex").toUpperCase()}`.slice(0, 10);

async function insertBooking(input: {
  status: "pending" | "accepted";
  source: "web" | "manual";
  start: DateTime;
  hours: number;
  extra?: Record<string, unknown>;
}): Promise<{ id: string; code: string }> {
  const c = code();
  const end = input.start.plus({ hours: input.hours });
  // Piano buffers: 30 minutes before, 15 after.
  const range = `[${input.start.minus({ minutes: 30 }).toUTC().toISO()},${end.plus({ minutes: 15 }).toUTC().toISO()})`;
  const { data, error } = await adminDb()
    .from("bookings")
    .insert({
      code: c,
      status: input.status,
      source: input.source,
      starts_at: input.start.toUTC().toISO(),
      ends_at: end.toUTC().toISO(),
      block_range: range,
      expires_at: input.status === "pending" ? DateTime.utc().plus({ hours: 72 }).toISO() : DateTime.utc().toISO(),
      client_name: `${NAME} (deleted after the test)`,
      email: CLIENT,
      phone: "070000000",
      event_type: "Automated test",
      venue_name: "Test venue",
      venue_address: "Test address",
      locale: "en",
      ...input.extra,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not insert a test booking: ${error?.message}`);
  const acts = await adminDb().from("booking_acts").insert({ booking_id: data.id, act_id: "piano" });
  if (acts.error) throw new Error(`Could not insert the act: ${acts.error.message}`);
  return { id: String(data.id), code: c };
}

/** Answers `pattern` (an admin API call) with an error, in this browser only. */
async function failWith(page: Page, pattern: string, status: number, body: Record<string, unknown>) {
  await page.route(pattern, (route) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }));
}

test("every admin error message meets the contrast and accessibility rules", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Inserts rows into the real database, so it runs once (desktop project)");
  // The hourly job (run by other live tests) must not tidy these rows up halfway.
  const release = await takeTurn("hourly-job");
  const codes: string[] = [];
  const enquiryIds: string[] = [];

  try {
    // --- Test rows -----------------------------------------------------------------
    const day = DateTime.now().setZone(ZONE).plus({ months: 8 }).startOf("day");
    const request = await insertBooking({
      status: "pending",
      source: "web",
      start: day.set({ hour: 11 }),
      hours: 1,
      // As if the hourly job had found its event deleted in Google.
      extra: { calendar_mismatch: { kind: "missing", detected_at: DateTime.utc().toISO(), event_start: null, event_end: null } },
    });
    codes.push(request.code);
    const gig = await insertBooking({ status: "accepted", source: "manual", start: day.set({ hour: 15 }), hours: 1 });
    codes.push(gig.code);
    const past = DateTime.utc().minus({ days: 3 }).startOf("hour");
    const reviewed = await insertBooking({
      status: "accepted",
      source: "web",
      start: past,
      hours: 2,
      extra: { review_requested_at: past.plus({ days: 1 }).toISO(), created_at: past.minus({ days: 20 }).toISO() },
    });
    codes.push(reviewed.code);
    const review = await adminDb()
      .from("reviews")
      .insert({ booking_id: reviewed.id, rating: 5, body: `${NAME}: a lovely evening.`, display_name: "A. Test", status: "pending" });
    if (review.error) throw new Error(`Could not insert the test review: ${review.error.message}`);
    const enquiry = await adminDb()
      .from("enquiries")
      .insert({ desired_date: day.toISODate(), client_name: `${NAME} (deleted after the test)`, email: CLIENT, locale: "en" })
      .select("id")
      .single();
    if (enquiry.error || !enquiry.data) throw new Error(`Could not insert the test enquiry: ${enquiry.error?.message}`);
    enquiryIds.push(String(enquiry.data.id));

    await signInAsAdmin(page);

    // --- Requests: the mismatch note, then a failed Accept --------------------------
    const card = page.locator(`[data-testid="request-card"][data-code="${request.code}"]`);
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("mismatch-note")).toBeVisible();
    await failWith(page, "**/api/admin/bookings/*/accept", 409, { error: "hold_lapsed" });
    await card.getByRole("button", { name: "Прифати", exact: true }).click();
    await expect(card.getByRole("alert")).toHaveText("Рокот на ова барање помина, па не може да се прифати.");
    await expectNoAxeViolations(page);

    // --- Gigs: Change time refused with the busy times, then Cancel refused ----------
    await page.getByRole("link", { name: "Свирки" }).click();
    const row = page.locator(`[data-testid="gig-row"][data-code="${gig.code}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await failWith(page, "**/api/admin/bookings/*/change-time", 409, {
      error: "calendar_conflict",
      conflicts: [{ start: day.set({ hour: 14 }).toUTC().toISO(), end: day.set({ hour: 17 }).toUTC().toISO() }],
    });
    await row.getByRole("button", { name: "Промени време" }).click();
    const move = page.getByRole("dialog", { name: `Ново време за ${gig.code}` });
    await move.getByRole("button", { name: "Зачувај" }).click();
    await expect(move.getByTestId("gig-action-error")).toContainText("Во тоа време календарот е зафатен");
    await expect(move.getByTestId("gig-action-error")).toContainText("14:00 – 17:00");
    await expectNoAxeViolations(page);
    await move.getByRole("button", { name: "Назад" }).click();

    await failWith(page, "**/api/admin/bookings/*/cancel", 409, { error: "not_active" });
    await row.getByRole("button", { name: "Откажи", exact: true }).click();
    const cancel = page.getByRole("dialog", { name: `Откажи ја свирката ${gig.code}` });
    await cancel.getByRole("button", { name: "Откажи ја свирката" }).click();
    await expect(cancel.getByTestId("gig-action-error")).toHaveText("Оваа резервација е веќе завршена.");
    await expectNoAxeViolations(page);
    await cancel.getByRole("button", { name: "Назад" }).click();

    // --- Reviews: a failed Approve -----------------------------------------------------
    await page.getByRole("link", { name: /^Рецензии/ }).click();
    const reviewCard = page.locator(`[data-testid="admin-review"][data-code="${reviewed.code}"]`);
    await expect(reviewCard).toBeVisible({ timeout: 30_000 });
    await failWith(page, "**/api/admin/reviews/*/approve", 404, { error: "not_found" });
    await reviewCard.getByRole("button", { name: "Одобри" }).click();
    await expect(reviewCard.getByRole("alert")).toHaveText("Рецензијата не постои.");
    await expectNoAxeViolations(page);

    // --- Settings: not saved, with the server's problems --------------------------------
    await page.getByRole("link", { name: "Поставки" }).click();
    await failWith(page, "**/api/admin/settings", 400, {
      error: "invalid_request",
      issues: [{ path: "settings.timezone", message: "Unknown timezone" }],
    });
    await page.getByRole("button", { name: "Зачувај ги поставките" }).click();
    const problems = page.getByTestId("settings-problems");
    await expect(problems).toContainText("Поставките не се зачувани:");
    await expect(problems).toContainText("settings.timezone: Unknown timezone");
    await expectNoAxeViolations(page);

    // --- Enquiries: a failed Close --------------------------------------------------------
    await page.getByRole("link", { name: /^Прашања/ }).click();
    const enquiryCard = page.getByTestId("enquiry-card").filter({ hasText: NAME });
    await expect(enquiryCard).toBeVisible({ timeout: 30_000 });
    await failWith(page, "**/api/admin/enquiries/*/status", 500, { error: "server_error" });
    await enquiryCard.getByRole("button", { name: "Затвори" }).click();
    await expect(enquiryCard.getByRole("alert")).toHaveText("Нешто не успеа. Обидете се повторно.");
    await expectNoAxeViolations(page);

    // Nothing reached the server: the rows are as they were inserted.
    expect((await findBooking(request.code))!.status).toBe("pending");
    expect((await findBooking(gig.code))!.status).toBe("accepted");
    const { data: r } = await adminDb().from("reviews").select("status").eq("booking_id", reviewed.id).single();
    expect(r?.status).toBe("pending");
    const { data: e } = await adminDb().from("enquiries").select("status").eq("id", enquiryIds[0]).single();
    expect(e?.status).toBe("new");
  } finally {
    try {
      for (const id of enquiryIds) await adminDb().from("enquiries").delete().eq("id", id);
      // Their reviews go with them (on delete cascade). None has a calendar event.
      for (const c of codes) {
        await deleteBookingByCode(c);
        expect(await findBooking(c)).toBeNull();
      }
      const { data } = await adminDb().from("enquiries").select("id").eq("email", CLIENT);
      expect(data).toEqual([]);
    } finally {
      release();
    }
  }
});
