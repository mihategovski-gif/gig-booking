// GET, POST /api/review/[token] (plan section 8.1): a client's private review
// link. GET returns the gig summary and a display-name suggestion while the
// link works (404 otherwise). POST saves the review as pending: 201; 400 with
// field errors; 404 when the link does not work; 409 when the gig already has
// a review; 429 at the rate limit; 503 when the database cannot be reached.
import type { NextRequest } from "next/server";
import { clientIp, REVIEW_RATE_LIMIT } from "@/lib/rate-limit";
import { sharedRateLimiter } from "@/lib/rate-limit-data";
import { handleGetReviewLink, handleSubmitReview } from "@/lib/reviews-api";
import { reviewService } from "@/lib/reviews-data";

const limiter = sharedRateLimiter("review", REVIEW_RATE_LIMIT);
const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

function unavailable(what: string, error: unknown) {
  console.error(`review link: ${what} failed (${error instanceof Error ? error.name : "unknown error"})`);
  return Response.json({ error: "unavailable" }, { status: 503, headers });
}

export async function GET(_request: NextRequest, { params }: RouteContext<"/api/review/[token]">) {
  const { token } = await params;
  try {
    const { status, body } = await handleGetReviewLink(token, reviewService());
    return Response.json(body, { status, headers });
  } catch (error) {
    return unavailable("read", error);
  }
}

export async function POST(request: NextRequest, { params }: RouteContext<"/api/review/[token]">) {
  const { token } = await params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  try {
    const { status, body: out } = await handleSubmitReview(
      { token, body, ip: clientIp(request.headers) },
      { getService: reviewService, limiter },
    );
    return Response.json(out, { status, headers });
  } catch (error) {
    return unavailable("submit", error);
  }
}
