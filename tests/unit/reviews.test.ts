// Reviews: tokens, the display-name suggestion, the API handlers (honeypot,
// rate limit, validation, status codes) and the two emails.
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { newReviewArtistEmail, reviewRequestEmail, starsText } from "@/lib/email-templates";
import { createRateLimiter } from "@/lib/rate-limit";
import {
  generateReviewToken,
  hashReviewToken,
  normaliseReviewToken,
  reviewLinkExpiresAt,
  splitReviews,
  suggestDisplayName,
  type AdminReview,
  type ReviewService,
  type SubmitResult,
} from "@/lib/reviews";
import { handleReviewAction, handleSubmitReview } from "@/lib/reviews-api";

const ACTS = [
  { id: "dj", nameMk: "Диџеј", nameEn: "DJ" },
  { id: "piano", nameMk: "Пијано", nameEn: "Piano" },
];
const CTX = { appUrl: "https://booking.example.test", zone: "Europe/Skopje", acts: ACTS };
const TOKEN = generateReviewToken();

describe("review tokens", () => {
  it("are 32 random bytes as base64url, different every time; only their SHA-256 is stored", () => {
    const tokens = new Set(Array.from({ length: 200 }, generateReviewToken));
    expect(tokens.size).toBe(200);
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(TOKEN, "base64url")).toHaveLength(32);
    expect(hashReviewToken(TOKEN)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashReviewToken(TOKEN)).toBe(hashReviewToken(TOKEN));
    expect(hashReviewToken(TOKEN)).not.toBe(hashReviewToken(generateReviewToken()));
  });

  it("anything that cannot be a token is refused before the database is asked", () => {
    expect(normaliseReviewToken(` ${TOKEN} `)).toBe(TOKEN);
    for (const bad of ["", "abc", `${TOKEN}=`, TOKEN.slice(1), `${TOKEN.slice(1)}/`, "'; drop table reviews; --"]) {
      expect(normaliseReviewToken(bad)).toBeNull();
    }
  });

  it("the link works until review_link_days after the gig's end", () => {
    const end = DateTime.fromISO("2027-06-12T22:00:00Z", { zone: "utc" });
    expect(reviewLinkExpiresAt(end, 60).toISO()).toBe("2027-08-11T22:00:00.000Z");
  });
});

describe("suggestDisplayName", () => {
  it("is the first name and last initial", () => {
    expect(suggestDisplayName("Ana Petrovska")).toBe("Ana P.");
    expect(suggestDisplayName("  Ана   Марија  Петровска ")).toBe("Ана П.");
    expect(suggestDisplayName("ana petrovska")).toBe("ana P.");
    expect(suggestDisplayName("Ѓорѓи ѕвездан")).toBe("Ѓорѓи Ѕ.");
    expect(suggestDisplayName("Madonna")).toBe("Madonna");
    expect(suggestDisplayName("   ")).toBe("");
    expect(suggestDisplayName("A".repeat(100) + " B")).toHaveLength(60);
  });
});

describe("POST /api/review/[token]", () => {
  const VALID = { rating: 5, body: "Great night", displayName: "Ana P.", website: "" };

  function setup(result: SubmitResult = { result: "created", id: "r1" }, limit = 5) {
    const calls: unknown[] = [];
    const service: Pick<ReviewService, "submit"> = {
      async submit(token, input) {
        calls.push({ token, input });
        return result;
      },
    };
    const limiter = createRateLimiter({ limit, windowMs: 3_600_000 });
    const send = (body: unknown, ip = "203.0.113.5") => handleSubmitReview({ token: TOKEN, body, ip }, { getService: () => service, limiter });
    return { calls, send };
  }

  it("saves a valid review: 201", async () => {
    const { calls, send } = setup();
    expect(await send({ ...VALID, body: "  Great night  " })).toEqual({ status: 201, body: { ok: true } });
    expect(calls).toEqual([{ token: TOKEN, input: { rating: 5, body: "Great night", displayName: "Ana P." } }]);
  });

  it("a filled honeypot gets a fake success and nothing is saved or counted", async () => {
    const { calls, send } = setup(undefined, 1);
    expect(await send({ ...VALID, website: "spam.example" })).toEqual({ status: 201, body: { ok: true } });
    expect(await send({ ...VALID, website: "spam.example" })).toEqual({ status: 201, body: { ok: true } });
    expect(calls).toEqual([]);
    expect((await send(VALID)).status).toBe(201);
  });

  it("is rate limited per IP like bookings: the sixth try within an hour gets 429", async () => {
    const { send } = setup({ result: "exists" });
    for (let i = 0; i < 5; i++) expect((await send(VALID)).status).toBe(409);
    expect(await send(VALID)).toEqual({ status: 429, body: { error: "rate_limited" } });
    expect((await send(VALID, "203.0.113.6")).status).toBe(409);
  });

  it("checks every field: 400 with field errors", async () => {
    const { calls, send } = setup(undefined, 100);
    const res = await send({ rating: 6, body: "x".repeat(1001), displayName: " ", website: "" });
    expect(res.status).toBe(400);
    expect(Object.keys((res.body as { fieldErrors: object }).fieldErrors).sort()).toEqual(["body", "displayName", "rating"]);
    expect((await send({ ...VALID, rating: 4.5 })).status).toBe(400);
    expect((await send({ ...VALID, rating: "5" })).status).toBe(400);
    expect((await send({ ...VALID, body: "   " })).status).toBe(400);
    expect((await send({ ...VALID, displayName: "x".repeat(61) })).status).toBe(400);
    expect((await send(null)).status).toBe(400);
    expect((await send([VALID])).status).toBe(400);
    expect(calls).toEqual([]);
    expect((await send({ ...VALID, body: "x".repeat(1000), displayName: "x".repeat(60), rating: 1 })).status).toBe(201);
  });

  it("404 when the link does not work, 409 when the gig already has a review", async () => {
    expect(await setup({ result: "invalid" }).send(VALID)).toEqual({ status: 404, body: { error: "not_found" } });
    expect(await setup({ result: "exists" }).send(VALID)).toEqual({ status: 409, body: { error: "review_exists" } });
  });
});

describe("admin review actions", () => {
  const service = {
    approve: async () => ({ ok: false as const, status: 404 as const, error: "not_found" as const }),
    hide: async () => ({ ok: false as const, status: 404 as const, error: "not_found" as const }),
    reply: async () => ({ ok: false as const, status: 404 as const, error: "not_found" as const }),
  };
  it("refuses ids that are not UUIDs and replies over 1,000 characters", async () => {
    expect(await handleReviewAction("approve", "1 or 1=1", {}, service)).toEqual({ status: 404, body: { error: "not_found" } });
    const id = "00000000-0000-4000-8000-000000000000";
    expect((await handleReviewAction("reply", id, { reply: "x".repeat(1001) }, service)).status).toBe(400);
    expect((await handleReviewAction("reply", id, { reply: 5 }, service)).status).toBe(400);
    expect((await handleReviewAction("reply", id, { reply: null }, service)).status).toBe(404);
  });

  it("the Reviews page lists pending first (oldest first), then published and hidden (newest first)", () => {
    const at = (h: number) => DateTime.fromISO("2027-01-01T00:00:00Z").plus({ hours: h });
    const r = (id: string, status: AdminReview["status"], h: number) => ({ id, status, createdAt: at(h) }) as AdminReview;
    const { pending, approved, hidden } = splitReviews([r("p2", "pending", 2), r("a1", "approved", 1), r("p1", "pending", 1), r("a3", "approved", 3), r("h", "hidden", 0)]);
    expect([pending.map((x) => x.id), approved.map((x) => x.id), hidden.map((x) => x.id)]).toEqual([["p1", "p2"], ["a3", "a1"], ["h"]]);
  });
});

describe("review emails", () => {
  const gig = {
    code: "K7M2Q9XWTA",
    locale: "en" as const,
    actIds: ["dj", "piano"],
    start: DateTime.fromISO("2027-06-12T18:00:00Z", { zone: "utc" }),
    end: DateTime.fromISO("2027-06-12T22:00:00Z", { zone: "utc" }),
    eventType: "Wedding <script>",
    venueName: "Lake Hotel",
    venueAddress: "Quay 1",
    clientName: "Ana <Petrovska>",
    email: "ana@example.com",
    phone: "+389 70 123 456",
    guests: 80,
    notes: null,
    expiresAt: DateTime.fromISO("2027-06-11T18:00:00Z", { zone: "utc" }),
  };

  it("review request: the private link, how long it works, and that only the chosen name is shown", () => {
    const url = `${CTX.appUrl}/en/review/${TOKEN}`;
    const mail = reviewRequestEmail(gig, CTX, { url, validUntil: reviewLinkExpiresAt(gig.end, 60) });
    expect(mail.subject).toBe("How was your event? · Saturday, 12 June 2027");
    expect(mail.text).toContain(url);
    expect(mail.text).toContain("works once, until Thursday, 12 August 2027 at 00:00");
    expect(mail.text).toContain("never shown");
    expect(mail.html).toContain(`href="${url}"`);
    expect(mail.html).toContain("Ana &lt;Petrovska&gt;");
    expect(mail.html).not.toContain("<script>");
    const mk = reviewRequestEmail({ ...gig, locale: "mk" }, CTX, { url, validUntil: reviewLinkExpiresAt(gig.end, 60) });
    expect(mk.subject).toBe("Како помина вашиот настан? · сабота, 12 јуни 2027");
  });

  it("new review (artist, Macedonian): rating, text, name, gig and the admin link; the text is escaped", () => {
    const review: AdminReview = {
      id: "11111111-2222-4333-8444-555555555555",
      bookingId: "b1",
      code: gig.code,
      rating: 4,
      body: "Lovely <img src=x onerror=alert(1)>\nSecond line",
      displayName: "Ana P.",
      status: "pending",
      artistReply: null,
      createdAt: DateTime.utc(),
      decidedAt: null,
      clientName: "Ana Petrovska",
      eventType: "Wedding",
      start: gig.start,
      end: gig.end,
      actIds: ["dj", "piano"],
    };
    const mail = newReviewArtistEmail(review, CTX);
    expect(mail.subject).toBe("Нова рецензија: 4/5 од Ana P.");
    expect(mail.text).toContain("★★★★☆ (4/5)");
    expect(mail.text).toContain(`${CTX.appUrl}/admin/reviews#review-${review.id}`);
    expect(mail.text).toContain("Диџеј + Пијано");
    expect(mail.html).toContain("Lovely &lt;img src=x onerror=alert(1)&gt;<br>Second line");
    expect(mail.html).not.toContain("<img");
    expect(starsText(0)).toBe("☆☆☆☆☆ (0/5)");
  });
});
