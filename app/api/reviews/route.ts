// GET /api/reviews (plan section 8.1): approved reviews and their count and
// average, from the published_reviews and review_stats views. Only what the
// public site shows: rating, text, display name, artist reply, event type,
// acts and the month of the gig.
import { connection } from "next/server";
import { supabaseAvailabilityData } from "@/lib/availability-data";
import { reviewsJson } from "@/lib/reviews-api";
import { supabasePublicReviewStore } from "@/lib/reviews-data";

export async function GET() {
  await connection();
  try {
    const [reviews, stats, config] = await Promise.all([
      supabasePublicReviewStore.published(),
      supabasePublicReviewStore.stats(),
      supabaseAvailabilityData.loadConfig(),
    ]);
    return Response.json(reviewsJson({ reviews, stats }, config.settings.timezone), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(`reviews: unavailable (${error instanceof Error ? error.name : "unknown error"})`);
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
