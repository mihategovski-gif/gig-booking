import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { OUTBOX_FILE } from "./tests/e2e/outbox-path";

// The tests start their own dev server on port 3100, never one you have
// running on 3000, so it is always started in outbox mode: every email the
// site would send is appended to .playwright/email-outbox.jsonl instead, and
// the tests read it. No real email leaves during `npm run test:e2e`.
//
// `npm run test:e2e:real-email` (playwright.real-email.config.ts) is the only
// run that sends real emails; it sets E2E_REAL_EMAIL=1.
const port = Number(process.env.E2E_PORT ?? 3100);

// A fresh CRON_SECRET for the test server, so the hourly job test can call
// POST /api/cron/hourly without one in .env.local. Set here, in the main
// process, so the test workers inherit the same value.
process.env.E2E_CRON_SECRET ??= randomBytes(32).toString("base64url");
const cronSecret = process.env.E2E_CRON_SECRET;
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${port}`;

export function e2eConfig(realEmail: boolean) {
  return defineConfig({
    testDir: "tests/e2e",
    testIgnore: realEmail ? undefined : ["**/real-email.spec.ts"],
    testMatch: realEmail ? ["real-email.spec.ts"] : undefined,
    fullyParallel: true,
    retries: process.env.CI ? 1 : 0,
    reporter: "list",
    use: { baseURL, trace: "retain-on-failure" },
    projects: [
      { name: "desktop", use: { ...devices["Desktop Chrome"] } },
      { name: "phone", use: { ...devices["Pixel 7"] } },
    ],
    // Starts the dev server unless E2E_BASE_URL points at a deployed site.
    webServer: process.env.E2E_BASE_URL
      ? undefined
      : {
          command: `npm run dev -- --port ${port}`,
          url: `${baseURL}/mk`,
          // Never reuse a server: one started elsewhere might send real emails.
          reuseExistingServer: false,
          timeout: 120_000,
          env: {
            EMAIL_OUTBOX_FILE: realEmail ? "" : OUTBOX_FILE,
            // Per-server limits, fresh for each run: test runs in the same hour
            // must not use up each other's allowance in the database's count.
            RATE_LIMITS_IN_MEMORY: "1",
            CRON_SECRET: cronSecret,
          },
        },
  });
}

export default e2eConfig(false);
