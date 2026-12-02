// Milestone 4: the booking wizard on the real availability endpoint, at the
// desktop and phone widths in playwright.config.ts.
//
// This test answers POST /api/bookings itself and checks what the page sends,
// so it can run at both widths without creating real bookings; free dates and
// times come from the real GET /api/availability (Google Calendar and the
// database). booking-live.spec.ts sends real requests (milestone 5).
import { expect, test, type Page } from "@playwright/test";

const FAKE_CODE = "TESTCODE7K";

/** Opens the first month (up to four) that has a free date and returns that month's availability. */
async function findMonthWithFreeDate(page: Page, hours: string, acts: string) {
  const calendar = page.getByTestId("month-calendar");
  for (let i = 0; i < 4; i++) {
    await expect(calendar).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    const firstDate = await calendar.locator("[data-date]").first().getAttribute("data-date");
    const month = firstDate!.slice(0, 7);
    if ((await calendar.locator("button[data-date]").count()) > 0) {
      const res = await page.request.get(`/api/availability?month=${month}&hours=${hours}&acts=${acts}`);
      expect(res.status()).toBe(200);
      return ((await res.json()) as { dates: Record<string, boolean> }).dates;
    }
    await page.getByRole("button", { name: "Следен месец" }).click();
  }
  throw new Error("No free date in the next four months");
}

test("a client completes a booking request", async ({ page }) => {
  // Server and browser must render the same text (dates, month names).
  const hydrationErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && /hydrat/i.test(msg.text())) hydrationErrors.push(msg.text());
  });
  let sent: Record<string, unknown> | null = null;
  await page.route("**/api/bookings", async (route) => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { code: FAKE_CODE, statusUrl: `/mk/booking/${FAKE_CODE}` } });
  });

  await page.goto("/mk/book");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Резервирај термин");

  // Piano only: no choice of act, the wizard starts with the length.
  await expect(page.getByRole("heading", { level: 2 }).first()).toContainText("Траење на свирката");
  await expect(page.locator("button[aria-pressed]").filter({ hasText: /Пијано/ })).toHaveCount(0);
  await expect(page.getByTestId("hours")).toHaveText("4 ч.");
  const continueButton = page.getByRole("button", { name: "Продолжи со вашите податоци" });
  await expect(continueButton).toBeDisabled();

  // Changing the length reads the month again; back to 4 hours.
  await page.getByRole("button", { name: "Подолго" }).click();
  await expect(page.getByTestId("hours")).toHaveText("4,5 ч.");
  await page.getByRole("button", { name: "Пократко" }).click();
  await expect(page.getByTestId("hours")).toHaveText("4 ч.");
  const dates = await findMonthWithFreeDate(page, "4", "piano");
  expect(hydrationErrors).toEqual([]);

  // The month view marks exactly the dates the API calls free; the rest are not buttons.
  const calendar = page.getByTestId("month-calendar");
  for (const [date, free] of Object.entries(dates)) {
    const cell = calendar.locator(`[data-date="${date}"]`);
    if (free) {
      await expect(cell, `${date} should be free`).toHaveJSProperty("tagName", "BUTTON");
    } else {
      await expect(cell, `${date} should be unavailable`).toHaveJSProperty("tagName", "SPAN");
      await expect(cell).toHaveClass(/line-through/);
    }
  }

  // Choose the first free date and the first free time.
  const date = Object.keys(dates).find((d) => dates[d])!;
  await calendar.locator(`button[data-date="${date}"]`).click();
  const firstSlot = page.getByTestId("slots").getByRole("button").first();
  await expect(firstSlot).toBeVisible({ timeout: 30_000 });
  const start = await firstSlot.getAttribute("data-start");
  const label = (await firstSlot.textContent())!;
  await firstSlot.click();
  await expect(firstSlot).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("selection-summary")).toContainText(label);
  await continueButton.click();

  // Details step.
  await expect(page.getByRole("heading", { name: "Вашите податоци" })).toBeFocused();
  await expect(page.getByTestId("booking-summary")).toContainText(`4 ч. · `);
  await expect(page.getByTestId("booking-summary")).toContainText(label);

  // Sending an empty form marks the missing fields and sends nothing.
  await page.getByRole("button", { name: "Испрати барање за резервација" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Проверете ги означените полиња." })).toBeVisible();
  await expect(page.getByLabel("Име и презиме")).toHaveAttribute("aria-invalid", "true");
  expect(sent).toBeNull();

  await page.getByLabel("Име и презиме").fill("Ана Петровска");
  await page.getByLabel("Е-пошта").fill("ana@example.com");
  await page.getByLabel("Телефон").fill("+389 70 123 456");
  await page.getByLabel("Вид на настан").fill("Свадба");
  await page.getByLabel("Име на местото").fill("Хотел Езеро");
  await page.getByLabel("Адреса на местото").fill("Кеј 1, Охрид");
  await page.getByLabel("Број на гости (незадолжително)").fill("180");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Испрати барање за резервација" }).click();

  await expect(page).toHaveURL(new RegExp(`/mk/booking/${FAKE_CODE}$`));
  expect(sent).toMatchObject({
    acts: ["piano"],
    hours: 4,
    start,
    clientName: "Ана Петровска",
    email: "ana@example.com",
    phone: "+389 70 123 456",
    eventType: "Свадба",
    venueName: "Хотел Езеро",
    venueAddress: "Кеј 1, Охрид",
    guests: 180,
    locale: "mk",
    consent: true,
    website: "",
  });
});

test("a time taken meanwhile sends the client back to choose again", async ({ page }) => {
  await page.route("**/api/bookings", (route) => route.fulfill({ status: 409, json: { error: "slot_taken" } }));

  await page.goto("/en/book");
  await expect(page.getByRole("heading", { level: 2 }).first()).toContainText("Length of the gig");
  const calendar = page.getByTestId("month-calendar");
  for (let i = 0; i < 4; i++) {
    await expect(calendar).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    if ((await calendar.locator("button[data-date]").count()) > 0) break;
    await page.getByRole("button", { name: "Next month" }).click();
  }
  await calendar.locator("button[data-date]").first().click();
  await page.getByTestId("slots").getByRole("button").first().click();
  await page.getByRole("button", { name: "Continue to your details" }).click();

  await page.getByLabel("Full name").fill("Ana Petrovska");
  await page.getByLabel("Email").fill("ana@example.com");
  await page.getByLabel("Phone").fill("070123456");
  await page.getByLabel("Type of event").fill("Wedding");
  await page.getByLabel("Venue name").fill("Lake Hotel");
  await page.getByLabel("Venue address").fill("Quay 1, Ohrid");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Send booking request" }).click();

  await expect(page.getByRole("alert").filter({ hasText: "That time was just taken. Please choose another." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue to your details" })).toBeDisabled();
  // The times are read again and the typed details are kept.
  await expect(page.getByTestId("slots").getByRole("button").first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("slots").getByRole("button").first().click();
  await page.getByRole("button", { name: "Continue to your details" }).click();
  await expect(page.getByLabel("Full name")).toHaveValue("Ana Petrovska");
});

test("unavailable dates cannot be focused", async ({ page }) => {
  await page.goto("/mk/book");
  const calendar = page.getByTestId("month-calendar");
  await expect(calendar).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  // Today is never bookable (48 hours' notice), so it is shown as unavailable.
  const unavailable = calendar.locator("span[data-date]").first();
  await expect(unavailable).toHaveClass(/line-through/);
  await expect(unavailable).not.toHaveAttribute("tabindex", /.*/);
});
