// GET /api/admin/reviews (plan section 8.2): every review with its gig. Admin session required.
import { adminRoute, jsonResponse } from "@/lib/admin-session";
import { handleListReviews } from "@/lib/reviews-api";
import { reviewService } from "@/lib/reviews-data";

export const GET = adminRoute(async () => {
  try {
    const { status, body } = await handleListReviews(reviewService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin reviews: read failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
