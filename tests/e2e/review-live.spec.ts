// Milestone 8, "done when": a review can be sent once, only from a valid link
// for a past accepted gig, and shows only after approval. On the REAL site and
// database.
//
// Test bookings only, with made-up example.com clients and PAST dates,
// inserted directly (as if the gigs had happened): an accepted gig two days
// ago (A), one that ended only two hours ago (D), a cancelled (B) and a
// declined (C) one, an accepted gig from 70 days ago whose link would already
// have stopped working (G), and an accepted gig the artist cancels after its
// link went out (F). Past gigs get no calendar events, and the test never
// touches a blocking calendar. Emails are recorded in the outbox, not sent.
// Every booking (with its review) is deleted afterwards (afterEach, so also
// when a check fails or the test times out).
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { DateTime } from "luxon";
import type { JobReport } from "../../lib/cron";
import { adminDb, appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, DEPLOYED, expectNoAxeViolations, outboxEmails, readOutbox, signInAsAdmin, takeTurn } from "./helpers";

const CLIENT = (who: string) => `e2e-review-${who.toLowerCase()}@example.com`;
const REVIEW_TEXT = `A wonderful evening: the piano at dinner, then the DJ until late. (e2e ${randomBytes(3).toString("hex")})`;
const REPLY_TEXT = "Thank you, it was a pleasure to play for you!";

test.skip(DEPLOYED, "Needs the test server's CRON_SECRET and outbox");
test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.setTimeout(300_000);

/** A past gig, inserted directly. Ends `endedHoursAgo` hours ago and lasts 2 hours. */
async function insertPast(who: string, status: "accepted" | "cancelled" | "declined", endedHoursAgo: number): Promise<{ id: string; code: string }> {
  const code = `E2EREV${randomBytes(3).toString("hex").toUpperCase()}`;
  const end = DateTime.utc().minus({ hours: endedHoursAgo }).startOf("minute");
  const start = end.minus({ hours: 2 });
  const { data, error } = await adminDb()
    .from("bookings")
    .insert({
      code,
      status,
      starts_at: start.toISO(),
      ends_at: end.toISO(),
      block_range: `[${start.toISO()},${end.toISO()})`,
      expires_at: start.toISO(),
      decided_at: start.minus({ days: 30 }).toISO(),
      client_name: "Ana Testova",
      email: CLIENT(who),
      phone: "070000000",
      event_type: "Automated test",
      venue_name: "Test venue",
      venue_address: "Test address",
      locale: "en",
      created_at: start.minus({ days: 40 }).toISO(),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not insert a test booking: ${error?.message}`);
  const acts = await adminDb().from("booking_acts").insert([{ booking_id: data.id, act_id: "piano" }, { booking_id: data.id, act_id: "dj" }]);
  if (acts.error) throw new Error(`Could not insert the acts: ${acts.error.message}`);
  return { id: String(data.id), code };
}

async function runJob(request: APIRequestContext): Promise<JobReport> {
  const res = await request.post("/api/cron/hourly", { headers: { Authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
  const body = await res.json();
  expect(res.status(), JSON.stringify(body)).toBe(200);
  return body as JobReport;
}

/** The path of the review link in an email (APP_URL may differ from the test server's address). */
function reviewPathFrom(text: string): string {
  const match = /https?:\/\/[^\s/]+(\/(?:en|mk)\/review\/[A-Za-z0-9_-]{43})/.exec(text);
  if (!match) throw new Error("No review link in the email");
  return match[1];
}

const reviewCards = (page: Page) => page.getByTestId("review-card").filter({ hasText: REVIEW_TEXT });

/** This test's bookings, for the clean-up. */
const codes: string[] = [];
const ids: string[] = [];
let release: (() => void) | null = null;

test.afterEach(async ({}, testInfo) => {
  // Only the project that ran the test cleans up (the phone project would otherwise race it).
  if (testInfo.project.name !== "desktop") return;
  try {
    // Delete every booking this test made (their reviews go with them), with any Gigs calendar event.
    const { data } = await adminDb().from("bookings").select("code").like("email", "e2e-review-%@example.com");
    for (const { code } of data ?? []) if (!codes.includes(code)) codes.push(code);
    const gigs = await gigsCalendarId();
    for (const c of codes) {
      const booking = await findBooking(c);
      await deleteBookingByCode(c);
      if (booking) expect(await appEventsFor(booking.id, gigs)).toEqual([]);
      expect(await findBooking(c)).toBeNull();
    }
    if (ids.length) expect((await adminDb().from("reviews").select("id").in("booking_id", ids)).data).toEqual([]);
  } finally {
    release?.();
    release = null;
  }
});

test("a review is sent once from a valid link for a past accepted gig and shows only after approval", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Uses the real database, so it runs once (desktop project)");
  // cron-live.spec.ts runs the job too: one at a time, so neither run does the other's work.
  release = await takeTurn("hourly-job");
  const startedAt = new Date(Date.now() - 5_000).toISOString();

  {
    // --- Past test gigs ---------------------------------------------------------------------
    const A = await insertPast("A", "accepted", 48); // due a review request
    const D = await insertPast("D", "accepted", 2); // ended only 2 hours ago: not yet
    const B = await insertPast("B", "cancelled", 52);
    const C = await insertPast("C", "declined", 56);
    const F = await insertPast("F", "accepted", 72); // cancelled after its link went out
    const G = await insertPast("G", "accepted", 70 * 24); // link would have stopped working (60 days)
    for (const b of [A, D, B, C, F, G]) {
      codes.push(b.code);
      ids.push(b.id);
    }
    test.info().annotations.push({ type: "bookings", description: JSON.stringify({ A, D, B, C, F, G }) });

    // Before anything: the review is nowhere on the site.
    await page.goto("/en/reviews");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What clients say");
    await expect(reviewCards(page)).toHaveCount(0);

    // --- The hourly job sends review requests --------------------------------------------------
    const first = await runJob(request);
    test.info().annotations.push({ type: "first run", description: JSON.stringify(first.reviewRequests) });
    expect(first.ok).toBe(true);
    // The emails and the database are what is checked (cron-live.spec.ts takes turns with
    // this test, but someone may run npm run cron:hourly by hand meanwhile).
    const requestMail = (who: string) => (m: { to: string; subject: string }) => m.to === CLIENT(who) && m.subject.startsWith("How was your event?");
    const [mailA] = await outboxEmails(startedAt, requestMail("A"), 1);
    const [mailF] = await outboxEmails(startedAt, requestMail("F"), 1);
    for (const who of ["B", "C", "D", "G"]) expect(readOutbox(startedAt).filter(requestMail(who)), who).toEqual([]);
    for (const b of [A, F]) expect((await adminDb().from("bookings").select("review_requested_at").eq("id", b.id).single()).data!.review_requested_at).not.toBeNull();
    for (const b of [B, C, D, G]) expect((await adminDb().from("bookings").select("review_requested_at").eq("id", b.id).single()).data!.review_requested_at).toBeNull();
    const pathA = reviewPathFrom(mailA.text);
    const pathF = reviewPathFrom(mailF.text);
    const tokenA = pathA.split("/").pop()!;
    // Only the hash is stored.
    expect((await adminDb().from("bookings").select("review_token_hash").eq("id", A.id).single()).data!.review_token_hash).not.toBe(tokenA);

    // A second run straight after sends nothing more to these clients.
    const mails = readOutbox(startedAt).filter((m) => m.to.startsWith("e2e-review-")).length;
    const second = await runJob(request);
    expect(second.reviewRequests.ok && second.reviewRequests.sent.filter((c) => codes.includes(c))).toEqual([]);
    expect(readOutbox(startedAt).filter((m) => m.to.startsWith("e2e-review-")).length).toBe(mails);

    // The browser's publishable key cannot save a review itself (only the server can).
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
    const direct = await anon.rpc("submit_review", { p_token_hash: "x", p_rating: 5, p_body: "x", p_display_name: "x", p_now: new Date().toISOString() });
    expect(direct.error, "publishable key must not run submit_review").not.toBeNull();

    // --- The artist cancels F after its link went out: that link stops working -----------------
    await signInAsAdmin(page);
    const cancel = await page.request.post(`/api/admin/bookings/${F.id}/cancel`, { data: {} });
    expect(cancel.status()).toBe(200);
    expect((await request.get(`/api/review/${pathF.split("/").pop()}`)).status()).toBe(404);
    await page.goto(pathF);
    await expect(page.getByTestId("review-invalid")).toContainText("This link doesn’t work");

    // A made-up link does not work either.
    await page.goto(`/en/review/${randomBytes(32).toString("base64url")}`);
    await expect(page.getByTestId("review-invalid")).toBeVisible();

    // --- The client leaves a review from A's link -------------------------------------------------
    const info = await request.get(`/api/review/${tokenA}`);
    expect(info.status()).toBe(200);
    expect(await info.json()).toMatchObject({ displayName: "Ana T.", gig: { acts: ["dj", "piano"], eventType: "Automated test" } });

    await page.goto(pathA);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("How was your event?");
    await expect(page.getByTestId("review-gig")).toContainText("DJ + Piano");
    await expect(page.getByLabel("Name shown with your review")).toHaveValue("Ana T.");
    await expectNoAxeViolations(page);
    // Sending with nothing chosen points at the missing fields.
    await page.getByRole("button", { name: "Send review" }).click();
    await expect(page.locator("#form-error")).toHaveText("Please check the marked fields.");
    await expect(page.getByRole("radio", { name: "1 star of 5" })).toBeFocused();
    // Click the third star, then move to five with the arrow keys (a real radio group).
    await page.locator("label", { has: page.getByRole("radio", { name: "3 stars of 5" }) }).click();
    await expect(page.getByRole("radio", { name: "3 stars of 5" })).toBeChecked();
    await expect(page.getByTestId("rating-word")).toHaveText("Good");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "5 stars of 5" })).toBeChecked();
    await expect(page.getByTestId("rating-word")).toHaveText("Excellent");
    await page.getByLabel("Your review", { exact: true }).fill(REVIEW_TEXT);
    await page.getByRole("button", { name: "Send review" }).click();
    await expect(page.getByTestId("review-result")).toHaveAttribute("data-outcome", "sent");
    await expect(page.getByRole("heading", { name: "Thank you!" })).toBeFocused();

    // The artist is told (in Macedonian), with a link to admin.
    const [artistMail] = await outboxEmails(startedAt, (m) => m.to === ADMIN_EMAIL && m.subject === "Нова рецензија: 5/5 од Ana T.", 1);
    expect(artistMail.text).toContain(REVIEW_TEXT);
    expect(artistMail.text).toMatch(/\/admin\/reviews#review-[0-9a-f-]{36}/);

    // --- The link works once -------------------------------------------------------------------
    await page.goto(pathA);
    await expect(page.getByTestId("review-used")).toContainText("A review has already been sent with this link.");
    expect((await request.get(`/api/review/${tokenA}`)).status()).toBe(404);
    const again = await request.post(`/api/review/${tokenA}`, {
      headers: { "x-nf-client-connection-ip": "203.0.113.80" },
      data: { rating: 1, body: "Trying a second time", displayName: "Someone", website: "" },
    });
    expect(again.status()).toBe(409);
    const { data: stored } = await adminDb().from("reviews").select("id, rating, body, display_name, status").eq("booking_id", A.id);
    expect(stored).toEqual([expect.objectContaining({ rating: 5, body: REVIEW_TEXT, display_name: "Ana T.", status: "pending" })]);

    // --- Not public before approval -----------------------------------------------------------------
    for (const path of ["/en/reviews", "/mk/reviews", "/en", "/mk"]) {
      await page.goto(path);
      await expect(page.locator("main")).toBeVisible();
      await expect(page.getByText(REVIEW_TEXT)).toHaveCount(0);
    }
    expect(JSON.stringify(await (await request.get("/api/reviews")).json())).not.toContain(REVIEW_TEXT);

    // --- The artist approves it in admin ------------------------------------------------------------
    await page.goto("/admin");
    await page.getByRole("link", { name: /^Рецензии/ }).click();
    await expect(page).toHaveURL(/\/admin\/reviews$/);
    const card = page.locator(`[data-testid="admin-review"][data-code="${A.code}"]`);
    await expect(card).toHaveAttribute("data-status", "pending");
    await expect(card).toContainText(REVIEW_TEXT);
    await expectNoAxeViolations(page);
    await card.getByRole("button", { name: "Одобри" }).click();
    await expect(card).toHaveAttribute("data-status", "approved", { timeout: 15_000 });

    // Now it shows: reviews page (both languages), home page, the public API.
    await page.goto("/en/reviews");
    await expect(reviewCards(page)).toHaveCount(1);
    await expect(reviewCards(page)).toContainText("Ana T.");
    await expect(reviewCards(page)).toContainText("Automated test · DJ + Piano");
    await expect(reviewCards(page).getByRole("img", { name: "5 out of 5 stars" })).toBeVisible();
    await expect(page.getByTestId("review-stats")).toBeVisible();
    await expect(page.getByTestId("social-strip")).toBeVisible();
    await expect(reviewCards(page)).not.toContainText(CLIENT("A"));
    await expectNoAxeViolations(page);
    await page.goto("/mk/reviews");
    await expect(reviewCards(page)).toContainText("Диџеј + Пијано");
    await page.goto("/en");
    await expect(page.getByTestId("home-reviews").getByText(REVIEW_TEXT)).toBeVisible();
    await expectNoAxeViolations(page);
    const api = (await (await request.get("/api/reviews")).json()) as { stats: { count: number }; reviews: Record<string, unknown>[] };
    const mine = api.reviews.find((r) => r.body === REVIEW_TEXT)!;
    expect(mine).toMatchObject({ rating: 5, displayName: "Ana T.", eventType: "Automated test", acts: ["dj", "piano"], artistReply: null });
    expect(Object.keys(mine).sort()).toEqual(["acts", "artistReply", "body", "displayName", "eventType", "gigMonth", "id", "rating"]);
    expect(api.stats.count).toBeGreaterThanOrEqual(1);

    // --- A public reply, then Hide takes it off the site ----------------------------------------------
    await page.goto(`/admin/reviews#review-${String(stored![0].id)}`);
    await card.getByLabel("Јавен одговор (не е задолжително)").fill(REPLY_TEXT);
    await card.getByRole("button", { name: "Зачувај одговор" }).click();
    await expect(card.getByRole("status")).toHaveText("Одговорот е зачуван.");
    await page.goto("/en/reviews");
    await expect(reviewCards(page)).toContainText(`Reply from the artist${REPLY_TEXT}`);

    await page.goto("/admin/reviews");
    await card.getByRole("button", { name: "Сокриј" }).click();
    await expect(card).toHaveAttribute("data-status", "hidden", { timeout: 15_000 });
    await page.goto("/en/reviews");
    await expect(reviewCards(page)).toHaveCount(0);
    // The client's words were never changed by any of this.
    expect((await adminDb().from("reviews").select("rating, body, display_name").eq("booking_id", A.id).single()).data).toEqual({
      rating: 5,
      body: REVIEW_TEXT,
      display_name: "Ana T.",
    });
  }
});
