// Admin access on the real server (plan sections 8.2 and 16), at desktop and
// phone width: every admin page sends visitors without a session to the login
// page, every admin API route answers 401, and the login form gives the same
// neutral answer without revealing the admin address. Sends no email: only a
// non-admin address is ever submitted here.
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { ADMIN_EMAILS } from "./helpers";

const NEUTRAL = "Ако оваа адреса има пристап, линкот за најава е на пат.";

function adminRoutes(dir = path.join(process.cwd(), "app", "api", "admin"), base = "/api/admin"): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return adminRoutes(full, `${base}/${name}`);
    return name === "route.ts" ? [base] : [];
  });
}

for (const pagePath of ["/admin", "/admin/gigs", "/admin/settings"]) {
  test(`${pagePath} without a session goes to the login page`, async ({ page }) => {
    await page.goto(pagePath);
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Најава во админ");
  });
}

test("every admin API route answers 401 without a session or with a made-up one", async ({ request }) => {
  // About 100 requests in a row, and the dev server compiles each route on its
  // first request: alone this takes about 25 s, more next to the other workers.
  test.setTimeout(120_000);
  const routes = adminRoutes().filter((r) => r !== "/api/admin/login");
  expect(routes.length).toBeGreaterThanOrEqual(7);
  const fake = "eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6Im5vYm9keUBleGFtcGxlLmNvbSJ9.c2ln";
  for (const route of routes) {
    const url = route.replace("[id]", "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b");
    for (const method of ["GET", "POST", "PUT"] as const) {
      for (const cookie of [undefined, `gb_admin_access=${fake}`]) {
        const res = await request.fetch(url, { method, headers: cookie ? { cookie } : {}, data: method === "GET" ? undefined : {} });
        // 405 when the route has no handler for that method; never anything else.
        expect([401, 405], `${method} ${url} ${cookie ? "made-up session" : "no session"}`).toContain(res.status());
        if (res.status() === 401) expect(await res.json()).toEqual({ error: "unauthorized" });
      }
    }
  }
});

test("the login form answers the same neutral message and never shows the admin address", async ({ page }) => {
  await page.goto("/admin/login");
  // Not indexed.
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await page.getByLabel("Е-пошта").fill(`not-the-admin-${Date.now()}@example.com`);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/admin/login")),
    page.getByRole("button", { name: "Испрати линк за најава" }).click(),
  ]);
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  await expect(page.getByTestId("login-message")).toContainText(NEUTRAL);
  const html = (await page.content()).toLowerCase();
  for (const email of ADMIN_EMAILS) expect(html).not.toContain(email);
});

test("a sign-in link that is not valid goes back to the login page with a message", async ({ page }) => {
  await page.goto("/admin/auth/callback?token_hash=not-a-real-token&type=magiclink");
  await expect(page).toHaveURL(/\/admin\/login\?error=link$/);
  await expect(page.getByRole("alert").filter({ hasText: "Линкот за најава не е важечки или е истечен" })).toBeVisible();
});

test("admin responses carry noindex", async ({ request }) => {
  const res = await request.get("/admin/login");
  expect(res.headers()["x-robots-tag"]).toContain("noindex");
});
