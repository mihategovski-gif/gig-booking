// Review API handlers (plan sections 8.1 and 8.2) without Next.js: input
// checks (Zod), honeypot, rate limit, calls into the review service, response
// shaping. The routes in app/api wrap these.

import { z } from "zod";
import type { ApiResult } from "./availability-api";
import type { RateLimiter } from "./rate-limit";
import {
  REPLY_MAX,
  reviewSubmissionSchema,
  type AdminReview,
  type AdminReviewResult,
  type PublicReview,
  type ReviewService,
  type ReviewStats,
} from "./reviews";

const iso = (dt: { toUTC(): { toISO(o: { suppressMilliseconds: boolean }): string | null } } | null) =>
  dt ? dt.toUTC().toISO({ suppressMilliseconds: true }) : null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Public
// ---------------------------------------------------------------------------

/** GET /api/review/[token]: the gig summary and a display-name suggestion while the link works; 404 otherwise. */
export async function handleGetReviewLink(token: string, service: Pick<ReviewService, "linkState">): Promise<ApiResult> {
  const state = await service.linkState(token);
  if (!state.valid) return { status: 404, body: { error: "not_found" } };
  const b = state.booking;
  return {
    status: 200,
    body: {
      gig: { acts: b.actIds, start: iso(b.start), end: iso(b.end), eventType: b.eventType, venueName: b.venueName },
      displayName: state.displayName,
      expiresAt: iso(state.expiresAt),
    },
  };
}

/**
 * POST /api/review/[token]: { rating, body, displayName } (plus the honeypot
 * `website`). 201 saved as pending; 400 field errors; 404 link not valid; 409 a
 * review already exists for the gig; 429 rate limit.
 */
export async function handleSubmitReview(
  input: { token: string; body: unknown; ip: string },
  deps: { getService: () => Pick<ReviewService, "submit">; limiter: RateLimiter },
): Promise<ApiResult> {
  const body = input.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: {} } };
  }
  const raw = body as Record<string, unknown>;

  // Honeypot: a fake success, so bots learn nothing. Nothing is stored or sent.
  if (typeof raw.website === "string" && raw.website.trim() !== "") return { status: 201, body: { ok: true } };

  if (!(await deps.limiter.hit(input.ip))) return { status: 429, body: { error: "rate_limited" } };

  const parsed = reviewSubmissionSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(parsed.error).fieldErrors } };
  }

  const result = await deps.getService().submit(input.token, parsed.data);
  if (result.result === "invalid") return { status: 404, body: { error: "not_found" } };
  if (result.result === "exists") return { status: 409, body: { error: "review_exists" } };
  return { status: 201, body: { ok: true } };
}

/** One approved review as the public API returns it: the month of the gig, never the date. */
export function publicReviewJson(r: PublicReview, zone: string) {
  return {
    id: r.id,
    rating: r.rating,
    body: r.body,
    displayName: r.displayName,
    artistReply: r.artistReply,
    eventType: r.eventType,
    acts: r.actIds,
    gigMonth: r.gigStart.setZone(zone).toFormat("yyyy-MM"),
  };
}

/** GET /api/reviews */
export function reviewsJson(input: { stats: ReviewStats; reviews: PublicReview[] }, zone: string) {
  return {
    stats: { count: input.stats.count, average: input.stats.average },
    reviews: input.reviews.map((r) => publicReviewJson(r, zone)),
  };
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

/** A review as admin receives it. Admin is signed in, so the client's name and the gig are included. */
export function adminReviewJson(r: AdminReview) {
  return {
    id: r.id,
    bookingId: r.bookingId,
    code: r.code,
    rating: r.rating,
    body: r.body,
    displayName: r.displayName,
    status: r.status,
    artistReply: r.artistReply,
    createdAt: iso(r.createdAt),
    decidedAt: iso(r.decidedAt),
    clientName: r.clientName,
    eventType: r.eventType,
    start: iso(r.start),
    end: iso(r.end),
    acts: r.actIds,
  };
}

export type AdminReviewJson = ReturnType<typeof adminReviewJson>;

export const replySchema = z.object({ reply: z.string().max(REPLY_MAX, `At most ${REPLY_MAX.toLocaleString("en")} characters`).nullable() });

export async function handleListReviews(service: Pick<ReviewService, "list">): Promise<ApiResult> {
  return { status: 200, body: { reviews: (await service.list()).map(adminReviewJson) } };
}

export type ReviewAction = "approve" | "hide" | "reply";

function actionResponse(result: AdminReviewResult): ApiResult {
  if (result.ok) return { status: 200, body: { review: adminReviewJson(result.review) } };
  return { status: result.status, body: { error: result.error } };
}

export async function handleReviewAction(
  action: ReviewAction,
  id: string,
  body: unknown,
  service: Pick<ReviewService, "approve" | "hide" | "reply">,
): Promise<ApiResult> {
  if (!UUID.test(id)) return { status: 404, body: { error: "not_found" } };
  switch (action) {
    case "approve":
      return actionResponse(await service.approve(id));
    case "hide":
      return actionResponse(await service.hide(id));
    case "reply": {
      const p = replySchema.safeParse(body ?? {});
      if (!p.success) return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(p.error).fieldErrors } };
      return actionResponse(await service.reply(id, p.data.reply));
    }
  }
}
