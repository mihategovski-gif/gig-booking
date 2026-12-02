// Milestone 1 smoke test: both locales render. The booking flow test
// required by the plan (section 16) is added in later milestones.
import { expect, test } from "@playwright/test";

test("/ redirects to /mk", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/mk$/);
});

test("/mk renders in Macedonian", async ({ page }) => {
  await page.goto("/mk");
  await expect(page.locator("html")).toHaveAttribute("lang", "mk");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Пијано во живо за вашиот настан.");
});

test("/en renders in English", async ({ page }) => {
  await page.goto("/en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Live piano for your event.");
});

test("language switch goes from /mk to /en", async ({ page }) => {
  await page.goto("/mk");
  await page.getByRole("link", { name: /English/ }).click();
  await expect(page).toHaveURL(/\/en$/);
});
