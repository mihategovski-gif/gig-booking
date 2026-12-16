// Shared helpers for the end-to-end tests that use the real site, database
// and Gigs calendar.
import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import "../../scripts/db/env";
import { adminEmailList } from "../../lib/admin-auth";
import { adminDb } from "../../scripts/bookings/booking-tools";
import { OUTBOX_FILE } from "./outbox-path";

/** Every ADMIN_EMAIL address; each receives the artist's emails. */
export const ADMIN_EMAILS = adminEmailList(process.env.ADMIN_EMAIL);
/** The first ADMIN_EMAIL address: the tests sign in with it and look for the artist's emails sent to it. */
export const ADMIN_EMAIL = ADMIN_EMAILS[0] ?? "";
/** Only `npm run test:e2e:real-email` sets this. */
export const REAL_EMAIL = process.env.E2E_REAL_EMAIL === "1";
/** Against a deployed site there is no outbox: tests that send email are skipped. */
export const DEPLOYED = !!process.env.E2E_BASE_URL;

// ---------------------------------------------------------------------------
// Email outbox (the test server records emails instead of sending them)
// ---------------------------------------------------------------------------

export interface OutboxEmail {
  at: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
}

export function readOutbox(since: string): OutboxEmail[] {
  let raw = "";
  try {
    raw = readFileSync(OUTBOX_FILE, "utf8");
  } catch {
    return [];
  }
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as OutboxEmail)
    .filter((m) => m.at >= since);
}

/** Waits until `filter` matches `count` emails recorded since `since` (emails are written just before a response). */
export async function outboxEmails(since: string, filter: (m: OutboxEmail) => boolean, count: number): Promise<OutboxEmail[]> {
  await expect.poll(() => readOutbox(since).filter(filter).length, { timeout: 15_000 }).toBe(count);
  return readOutbox(since).filter(filter);
}

// ---------------------------------------------------------------------------
// Admin sign-in without an email
// ---------------------------------------------------------------------------

/**
 * Signs this page's browser in as the admin. Supabase's admin API makes a
 * sign-in link for ADMIN_EMAIL without sending any email; the page opens it
 * (the token-hash form of /admin/auth/callback), exactly as a link from a
 * custom email template would be opened.
 */
export async function signInAsAdmin(page: Page): Promise<void> {
  const { data, error } = await adminDb().auth.admin.generateLink({ type: "magiclink", email: ADMIN_EMAIL });
  if (error || !data.properties?.hashed_token) throw new Error(`Could not make a sign-in link: ${error?.message ?? "no token"}`);
  await page.goto(`/admin/auth/callback?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=magiclink`);
  await expect(page).toHaveURL(/\/admin$/);
}

/** The first date (YYYY-MM-DD) in `month` with at least `minSlots` free starts, and its slots. */
export async function freeDate(
  request: Page["request"],
  month: string,
  query: { hours: number; acts: string },
  minSlots: number,
  /** An extra condition on the day's free starts (for example: a given start is among them). */
  accept: (slots: { start: string; end: string; label: string }[]) => boolean = () => true,
): Promise<{ date: string; slots: { start: string; end: string; label: string }[] }> {
  const res = await request.get(`/api/availability?month=${month}&hours=${query.hours}&acts=${query.acts}`);
  expect(res.status()).toBe(200);
  const dates = Object.entries(((await res.json()) as { dates: Record<string, boolean> }).dates)
    .filter(([, free]) => free)
    .map(([d]) => d);
  for (const date of dates) {
    const r = await request.get(`/api/availability?date=${date}&hours=${query.hours}&acts=${query.acts}`);
    const slots = ((await r.json()) as { slots: { start: string; end: string; label: string }[] }).slots;
    if (slots.length >= minSlots && accept(slots)) return { date, slots };
  }
  throw new Error(`No date in ${month} with ${minSlots} free starts`);
}

// ---------------------------------------------------------------------------
// Accessibility (axe-core, WCAG 2.2 A and AA rules)
// ---------------------------------------------------------------------------

export async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.help} — ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`,
  );
  expect(summary, summary.join("\n")).toEqual([]);
}

// ---------------------------------------------------------------------------
// Taking turns between test files (separate worker processes)
// ---------------------------------------------------------------------------

/**
 * Waits until no other test holds `name`, then holds it until `release()` is
 * called. The tests that run the hourly job on the real database take turns,
 * so one run never finishes another test's set-up (or meets its lease). A
 * lock older than 10 minutes is from a crashed run and is taken over.
 */
export async function takeTurn(name: string, waitMs = 240_000): Promise<() => void> {
  const { mkdirSync, openSync, closeSync, statSync, unlinkSync } = await import("node:fs");
  const path = await import("node:path");
  const file = path.join(process.cwd(), ".playwright", `${name}.lock`);
  mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      closeSync(openSync(file, "wx"));
      return () => {
        try {
          unlinkSync(file);
        } catch {
          // already gone
        }
      };
    } catch {
      try {
        if (Date.now() - statSync(file).mtimeMs > 10 * 60_000) unlinkSync(file);
      } catch {
        // released meanwhile
      }
      if (Date.now() > deadline) throw new Error(`Waited too long for "${name}"`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
