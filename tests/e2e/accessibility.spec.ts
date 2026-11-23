// Accessibility pass (milestone 7, plan section 15): axe-core finds no
// violations on the public pages and the admin login, at desktop and phone
// width; the skip link works; every page has one h1. The status page with a
// real booking is checked in cron-live.spec.ts and admin-live.spec.ts, the
// review form and the reviews page with a review in review-live.spec.ts.
import { expect, test } from "@playwright/test";
import { expectNoAxeViolations } from "./helpers";

const PAGES = [
  "/mk",
  "/en",
  "/mk/book",
  "/en/book?acts=dj",
  "/mk/privacy",
  "/en/privacy",
  "/en/booking/K7M2Q9XWTA",
  "/mk/reviews",
  "/en/reviews",
  "/mk/review/not-a-real-review-link-0000000000000000000",
  "/admin/login",
];

for (const path of PAGES) {
  test(`no accessibility violations on ${path}`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("h1")).toHaveCount(1);
    await expectNoAxeViolations(page);
  });
}

test("the skip link is the first thing Tab reaches and moves to the content", async ({ page }) => {
  await page.goto("/en");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
});
