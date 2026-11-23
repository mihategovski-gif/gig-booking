// Reviews (plan sections 11 and 12, task 4) against a real PostgreSQL test
// database (PGlite, or TEST_DATABASE_URL; never DATABASE_URL), with a fake
// mailbox. Milestone 8 "done when": a review can be sent once, only from a
// valid link for a past accepted gig, and shows only after approval. Also the
// review rules of section 16: one per booking, immutable client fields, token
// validity; and edge case 5 (a gig cancelled the next morning gets no review
// request).
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRateLimiter } from "@/lib/rate-limit";
import { generateReviewToken, hashReviewToken, type ReviewSubmission } from "@/lib/reviews";
import { handleGetReviewLink, handleSubmitReview, reviewsJson } from "@/lib/reviews-api";
import { ADMIN_EMAIL, APP_URL, bookingEnv } from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const ZONE = "Europe/Skopje";

const REVIEW: ReviewSubmission = { rating: 5, body: "Wonderful evening, <b>everyone</b> danced.", displayName: "Ana P." };

describe.skipIf(!available)("reviews (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;
  let slot = 0;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t);
    slot = 0;
  });
  afterEach(async () => {
    await t.close();
  });

  /**
   * A booking that ended `endedHoursAgo` hours ago, inserted directly (as if
   * it had happened). Without `endedHoursAgo` or `start`, each gets its own
   * day (two days ago, five, eight, ...), so they never overlap.
   */
  async function pastGig(
    options: {
      status?: "accepted" | "declined" | "cancelled" | "expired" | "pending";
      endedHoursAgo?: number;
      email?: string | null;
      source?: "web" | "manual";
      clientName?: string;
      locale?: "mk" | "en";
      start?: DateTime;
      token?: string;
    } = {},
  ) {
    slot++;
    const end = options.start
      ? options.start.plus({ hours: 2 })
      : options.endedHoursAgo !== undefined
        ? DateTime.utc().minus({ hours: options.endedHoursAgo }).startOf("minute")
        : DateTime.utc().minus({ hours: 48, days: (slot - 1) * 3 }).startOf("minute");
    const start = options.start ?? end.minus({ hours: 2 });
    const code = `PAST${String(slot).padStart(6, "0")}`;
    const email = options.email === undefined ? `client${slot}@example.com` : options.email;
    const source = options.source ?? "web";
    const { rows } = await env.db.query<{ id: string }>(
      `insert into bookings (code, status, source, starts_at, ends_at, block_range, expires_at, client_name, email, phone,
                             event_type, venue_name, venue_address, locale, review_token_hash, review_requested_at)
       values ($1, $2::booking_status, $3, $4, $5, tstzrange($4::timestamptz, $5::timestamptz), $4, $6, $7, $8,
               'Wedding', 'Lake Hotel', $9, $10, $11, $12)
       returning id::text as id`,
      [
        code,
        options.status ?? "accepted",
        source,
        start.toISO(),
        end.toISO(),
        options.clientName ?? "Ana Petrovska",
        email,
        source === "manual" ? null : "+389 70 123 456",
        source === "manual" ? null : "Quay 1, Ohrid",
        options.locale ?? "en",
        options.token ? hashReviewToken(options.token) : null,
        options.token ? DateTime.utc().toISO() : null,
      ],
    );
    await env.db.query("insert into booking_acts (booking_id, act_id) values ($1, 'piano'), ($1, 'dj')", [rows[0].id]);
    return { id: rows[0].id, code, email };
  }

  async function run() {
    const outcome = await env.job.run();
    if (outcome.status !== "done") throw new Error("job did not run");
    const r = outcome.report.reviewRequests;
    if (!r.ok) throw new Error(`review requests failed: ${r.error}`);
    return { sent: r.sent, failed: r.failed, report: outcome.report };
  }

  async function bookingRow(code: string) {
    return (await env.booking(code))!;
  }

  /** The token in the link of a review-request email. */
  function tokenFrom(text: string, locale = "en"): string {
    const match = new RegExp(`${APP_URL}/${locale}/review/([A-Za-z0-9_-]{43})`).exec(text);
    if (!match) throw new Error("no review link in the email");
    return match[1];
  }

  // -------------------------------------------------------------------------
  // Task 4: review requests
  // -------------------------------------------------------------------------

  describe("hourly job, task 4", () => {
    it("emails one private link for an accepted gig that ended over 24 hours ago, stores only its hash, and sends nothing on a second run", async () => {
      const gig = await pastGig({ endedHoursAgo: 30 });
      const first = await run();
      expect(first.sent).toEqual([gig.code]);
      expect(first.report.ok).toBe(true);

      expect(env.mailbox).toHaveLength(1);
      const mail = env.mailbox[0];
      expect(mail.to).toBe(gig.email);
      expect(mail.subject).toMatch(/^How was your event\? · /);
      const token = tokenFrom(mail.text);
      expect(mail.html).toContain(`/en/review/${token}`);

      const row = await bookingRow(gig.code);
      expect(row.review_token_hash).toBe(hashReviewToken(token));
      expect(row.review_token_hash).not.toBe(token);
      expect(row.review_requested_at).not.toBeNull();
      expect(JSON.stringify(row)).not.toContain(token);

      const second = await run();
      expect(second.sent).toEqual([]);
      expect(second.failed).toEqual([]);
      expect(env.mailbox).toHaveLength(1);
      expect((await bookingRow(gig.code)).review_requested_at).toEqual(row.review_requested_at);
    });

    it("only asks accepted gigs with an email, 24 hours after the end and while the link would still work", async () => {
      const due = await pastGig({ endedHoursAgo: 25 });
      const tooSoon = await pastGig({ endedHoursAgo: 23 });
      const declined = await pastGig({ status: "declined" });
      const cancelled = await pastGig({ status: "cancelled" });
      const expired = await pastGig({ status: "expired" });
      const manualNoEmail = await pastGig({ source: "manual", email: null });
      const manualWithEmail = await pastGig({ source: "manual", email: "manual@example.com", locale: "mk" });
      // The link would have stopped working already (60 days after the gig).
      const tooOld = await pastGig({ start: DateTime.utc().minus({ days: 61, hours: 2 }) });
      const future = await env.service.createRequest({
        acts: ["piano"],
        hours: 1,
        start: DateTime.now().setZone(ZONE).plus({ days: 20 }).set({ hour: 12, minute: 0, second: 0, millisecond: 0 }).toUTC().toISO()!,
        clientName: "Future Client",
        email: "future@example.com",
        phone: "+389 70 000 000",
        eventType: "Party",
        venueName: "Club",
        venueAddress: "Street 1",
        guests: null,
        notes: null,
        locale: "en",
        consent: true,
        website: "",
      } as never);
      if (future.kind !== "created") throw new Error("future booking not created");
      await env.admin.accept(String((await bookingRow(future.code)).id), {});
      env.mailbox.length = 0;

      const { sent } = await run();
      expect(sent.sort()).toEqual([due.code, manualWithEmail.code].sort());
      expect(env.mailbox.map((m) => m.to).sort()).toEqual([due.email, "manual@example.com"].sort());
      // The manual gig's client gets it in their language.
      expect(env.mailbox.find((m) => m.to === "manual@example.com")!.text).toContain(`${APP_URL}/mk/review/`);
      for (const code of [tooSoon.code, declined.code, cancelled.code, expired.code, manualNoEmail.code, tooOld.code, future.code]) {
        expect((await bookingRow(code)).review_requested_at, code).toBeNull();
      }
    });

    it("edge case 5: a gig cancelled the next morning gets no review request", async () => {
      const gig = await pastGig({ endedHoursAgo: 10 });
      const result = await env.admin.cancel(gig.id, { message: "The event did not take place." });
      expect(result.ok).toBe(true);
      env.mailbox.length = 0;
      // Even once the 24 hours have passed.
      await env.db.query("update bookings set starts_at = starts_at - interval '1 day', ends_at = ends_at - interval '1 day', block_range = tstzrange(lower(block_range) - interval '1 day', upper(block_range) - interval '1 day') where id = $1", [gig.id]);

      expect((await run()).sent).toEqual([]);
      expect(env.mailbox).toEqual([]);
      expect((await bookingRow(gig.code)).review_requested_at).toBeNull();
    });

    it("when the email cannot be sent, the request is undone and the next run sends it", async () => {
      const gig = await pastGig();
      env.failEmails(true);
      const first = await run();
      expect([first.sent, first.failed]).toEqual([[], [gig.code]]);
      const row = await bookingRow(gig.code);
      expect([row.review_requested_at, row.review_token_hash]).toEqual([null, null]);
      expect(env.logs.some((l) => l.includes(`booking ${gig.code}: email (client: review request): not sent`))).toBe(true);
      expect(env.logs.join("\n")).not.toContain(gig.email);

      env.failEmails(false);
      expect((await run()).sent).toEqual([gig.code]);
      expect(env.mailbox).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // The link and the review
  // -------------------------------------------------------------------------

  describe("review link", () => {
    it("works for a past accepted gig: shows the gig and suggests a display name", async () => {
      const token = generateReviewToken();
      await pastGig({ token, clientName: "  Ана   Петровска " });
      const state = await env.reviews.linkState(token);
      expect(state.valid).toBe(true);
      if (!state.valid) return;
      expect(state.displayName).toBe("Ана П.");
      expect(state.booking.actIds.sort()).toEqual(["dj", "piano"]);

      const res = await handleGetReviewLink(token, env.reviews);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ displayName: "Ана П.", gig: { eventType: "Wedding", venueName: "Lake Hotel" } });
      // Only the gig summary: no contact details.
      expect(JSON.stringify(res.body)).not.toMatch(/example\.com|\+389|Quay/);
    });

    it("unknown, malformed and made-up tokens are refused", async () => {
      await pastGig({ token: generateReviewToken() });
      for (const token of ["", "abc", generateReviewToken(), `${generateReviewToken()}x`, "../../etc/passwd"]) {
        expect(await env.reviews.linkState(token)).toEqual({ valid: false, reason: "unknown" });
        expect((await handleGetReviewLink(token, env.reviews)).status).toBe(404);
        expect(await env.reviews.submit(token, REVIEW)).toEqual({ result: "invalid" });
      }
      expect(await env.count()).toBe(1);
      const { rows } = await env.db.query("select * from reviews");
      expect(rows).toEqual([]);
    });

    it("stops working after the review link lifetime (setting) and for a gig that is no longer accepted", async () => {
      const oldToken = generateReviewToken();
      await pastGig({ token: oldToken, start: DateTime.utc().minus({ days: 61, hours: 3 }) });
      expect(await env.reviews.linkState(oldToken)).toEqual({ valid: false, reason: "expired" });
      expect(await env.reviews.submit(oldToken, REVIEW)).toEqual({ result: "invalid" });
      // A longer lifetime in Settings makes it work again.
      await env.db.query("update settings set review_link_days = 90");
      expect((await env.reviews.linkState(oldToken)).valid).toBe(true);

      const token = generateReviewToken();
      const gig = await pastGig({ token });
      await env.admin.cancel(gig.id, {});
      expect(await env.reviews.linkState(token)).toEqual({ valid: false, reason: "not_accepted" });
      expect(await env.reviews.submit(token, REVIEW)).toEqual({ result: "invalid" });
    });
  });

  describe("sending a review", () => {
    it("is saved as pending, emails the artist once, and the link then stops working (409 on a second send)", async () => {
      const token = generateReviewToken();
      const gig = await pastGig({ token });
      const limiter = createRateLimiter({ limit: 100, windowMs: 3_600_000 });
      const send = (body: unknown) => handleSubmitReview({ token, body, ip: "203.0.113.1" }, { getService: () => env.reviews, limiter });

      expect((await send({ ...REVIEW, website: "" })).status).toBe(201);
      const { rows } = await env.db.query<Record<string, unknown>>("select r.*, b.code from reviews r join bookings b on b.id = r.booking_id");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ code: gig.code, rating: 5, body: REVIEW.body, display_name: "Ana P.", status: "pending", artist_reply: null });

      expect(env.mailbox).toHaveLength(1);
      const mail = env.mailbox[0];
      expect(mail.to).toBe(ADMIN_EMAIL);
      expect(mail.subject).toBe("Нова рецензија: 5/5 од Ana P.");
      expect(mail.text).toContain(REVIEW.body);
      expect(mail.text).toContain(`${APP_URL}/admin/reviews#review-${String(rows[0].id)}`);
      expect(mail.html).toContain("&lt;b&gt;everyone&lt;/b&gt;");
      expect(mail.html).not.toContain("<b>everyone</b>");

      expect(await env.reviews.linkState(token)).toEqual({ valid: false, reason: "used" });
      expect((await handleGetReviewLink(token, env.reviews)).status).toBe(404);
      const again = await send({ rating: 1, body: "Changed my mind", displayName: "Someone else" });
      expect(again).toEqual({ status: 409, body: { error: "review_exists" } });
      const after = await env.db.query("select rating, body from reviews");
      expect(after.rows).toEqual([{ rating: 5, body: REVIEW.body }]);
      expect(env.mailbox).toHaveLength(1);
    });

    it("two sends at the same moment give one review", async () => {
      const token = generateReviewToken();
      await pastGig({ token });
      const results = await Promise.all([env.reviews.submit(token, REVIEW), env.reviews.submit(token, { ...REVIEW, rating: 4 })]);
      expect(results.map((r) => r.result).sort()).toEqual(["created", "exists"]);
      const { rows } = await env.db.query("select count(*)::int as n from reviews");
      expect(rows).toEqual([{ n: 1 }]);
    });

    it("the database allows one review per booking", async () => {
      const gig = await pastGig();
      await env.db.query("insert into reviews (booking_id, rating, body, display_name) values ($1, 5, 'First', 'A')", [gig.id]);
      await expect(env.db.query("insert into reviews (booking_id, rating, body, display_name) values ($1, 4, 'Second', 'B')", [gig.id])).rejects.toThrow();
    });

    it("the client's rating, text and display name can never be changed, also not by the artist", async () => {
      const token = generateReviewToken();
      await pastGig({ token });
      const created = await env.reviews.submit(token, REVIEW);
      if (created.result !== "created") throw new Error("not created");
      for (const change of ["rating = 1", "body = 'Edited'", "display_name = 'Edited'"]) {
        await expect(env.db.query(`update reviews set ${change} where id = $1`, [created.id])).rejects.toThrow(/immutable/);
      }
      // Moderation changes only the status and the reply.
      expect((await env.reviews.approve(created.id)).ok).toBe(true);
      expect((await env.reviews.reply(created.id, "  Thank you, Ana!  ")).ok).toBe(true);
      const hidden = await env.reviews.hide(created.id);
      if (!hidden.ok) throw new Error("hide failed");
      expect([hidden.review.rating, hidden.review.body, hidden.review.displayName, hidden.review.status, hidden.review.artistReply]).toEqual([
        5,
        REVIEW.body,
        "Ana P.",
        "hidden",
        "Thank you, Ana!",
      ]);
      expect((await env.reviews.reply(created.id, "")).ok && (await env.reviewStore.getForAdmin(created.id))!.artistReply).toBeNull();
      expect(await env.reviews.approve("00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, status: 404, error: "not_found" });
    });
  });

  // -------------------------------------------------------------------------
  // What the public sees
  // -------------------------------------------------------------------------

  describe("public reviews", () => {
    async function review(rating: number, status: "pending" | "approved" | "hidden", start?: DateTime) {
      const token = generateReviewToken();
      await pastGig({ token, start });
      const r = await env.reviews.submit(token, { rating, body: `Review with ${rating} stars`, displayName: `Client ${rating}` });
      if (r.result !== "created") throw new Error("not created");
      if (status === "approved") await env.reviews.approve(r.id);
      if (status === "hidden") await env.reviews.hide(r.id);
      return r.id;
    }

    it("shows a review only after approval; count and average use approved reviews only", async () => {
      const five = await review(5, "pending");
      await review(3, "approved");
      await review(1, "hidden");
      await review(2, "pending");

      let published = await env.publicReviews.published();
      expect(published.map((r) => r.rating)).toEqual([3]);
      expect(await env.publicReviews.stats()).toEqual({ count: 1, average: 3 });

      await env.reviews.approve(five);
      published = await env.publicReviews.published();
      expect(published.map((r) => r.rating).sort()).toEqual([3, 5]);
      expect(await env.publicReviews.stats()).toEqual({ count: 2, average: 4 });

      await env.reviews.hide(five);
      expect((await env.publicReviews.published()).map((r) => r.rating)).toEqual([3]);
    });

    it("the public JSON holds no personal data and gives the gig's month in the artist's timezone", async () => {
      // 00:30 on 1 June in Skopje is still 31 May in UTC. (The link must still work for a gig that long ago.)
      await env.db.query("update settings set review_link_days = 365");
      const id = await review(4, "approved", DateTime.fromISO("2026-06-01T00:30", { zone: ZONE }).toUTC());
      await env.reviews.reply(id, "Thanks!");
      const body = reviewsJson({ reviews: await env.publicReviews.published(), stats: await env.publicReviews.stats() }, ZONE);
      expect(body).toEqual({
        stats: { count: 1, average: 4 },
        reviews: [
          { id, rating: 4, body: "Review with 4 stars", displayName: "Client 4", artistReply: "Thanks!", eventType: "Wedding", acts: ["dj", "piano"], gigMonth: "2026-06" },
        ],
      });
      expect(JSON.stringify(body)).not.toMatch(/Ana|Petrovska|example\.com|\+389|Quay|Lake Hotel|PAST/);
    });
  });
});
