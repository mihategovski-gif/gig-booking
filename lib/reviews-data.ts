// Real dependencies of the reviews: Supabase (secret key) and Resend.
import "server-only";
import { notificationEmail } from "./admin-auth";
import { cache } from "react";
import type { DateTime } from "luxon";
import { appUrl, supabaseAvailabilityData } from "./availability-data";
import { db } from "./db";
import {
  ADMIN_REVIEW_SELECT,
  mapAdminReviewRow,
  mapPublicReviewRow,
  mapReviewLinkRow,
  mapReviewStatsRow,
  parseSubmitReviewResult,
} from "./db-mappers";
import { sendEmail } from "./email";
import { createReviewService, type PublicReviewStore, type ReviewService, type ReviewStore } from "./reviews";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

const isoOf = (dt: DateTime) => dt.toUTC().toISO()!;

type BookingPart = Record<string, unknown> & { booking_acts?: { act_id: string }[] | null };
type ReviewRow = Record<string, unknown> & { bookings: BookingPart | BookingPart[] | null };

/** Flattens a review with its embedded booking for mapAdminReviewRow. */
function toAdminReview(row: ReviewRow) {
  const booking = (Array.isArray(row.bookings) ? row.bookings[0] : row.bookings) ?? {};
  const { booking_acts, ...bookingColumns } = booking;
  const review: Record<string, unknown> = { ...row };
  delete review.bookings;
  return mapAdminReviewRow({ ...bookingColumns, ...review }, (booking_acts ?? []).map((a) => a.act_id));
}

export const supabaseReviewStore: ReviewStore = {
  async findByTokenHash(hash) {
    const { data, error } = await db()
      .from("bookings")
      .select("id, code, status, locale, starts_at, ends_at, event_type, venue_name, client_name, booking_acts(act_id), reviews(id)")
      .eq("review_token_hash", hash)
      .maybeSingle();
    if (error) fail("read the review link", error);
    if (!data) return null;
    const row = data as unknown as BookingPart & { reviews: unknown };
    const reviews = Array.isArray(row.reviews) ? row.reviews : row.reviews ? [row.reviews] : [];
    return mapReviewLinkRow(row, (row.booking_acts ?? []).map((a) => a.act_id), reviews.length > 0);
  },

  async submit(hash, input, now) {
    const { data, error } = await db().rpc("submit_review", {
      p_token_hash: hash,
      p_rating: input.rating,
      p_body: input.body,
      p_display_name: input.displayName,
      p_now: isoOf(now),
    });
    if (error) fail("save the review", error);
    return parseSubmitReviewResult(data);
  },

  async listForAdmin() {
    const { data, error } = await db().from("reviews").select(ADMIN_REVIEW_SELECT).order("created_at", { ascending: false });
    if (error) fail("read reviews", error);
    return ((data ?? []) as unknown as ReviewRow[]).map(toAdminReview);
  },

  async getForAdmin(id) {
    const { data, error } = await db().from("reviews").select(ADMIN_REVIEW_SELECT).eq("id", id).maybeSingle();
    if (error) fail("read the review", error);
    return data ? toAdminReview(data as unknown as ReviewRow) : null;
  },

  async setStatus(id, status, now) {
    const { data, error } = await db().from("reviews").update({ status, decided_at: isoOf(now) }).eq("id", id).select("id");
    if (error) fail("update the review", error);
    return (data ?? []).length === 1;
  },

  async setReply(id, reply) {
    const { data, error } = await db().from("reviews").update({ artist_reply: reply }).eq("id", id).select("id");
    if (error) fail("save the reply", error);
    return (data ?? []).length === 1;
  },
};

export const supabasePublicReviewStore: PublicReviewStore = {
  async published(limit) {
    let query = db().from("published_reviews").select("*").order("created_at", { ascending: false });
    if (limit) query = query.limit(limit);
    const { data, error } = await query;
    if (error) fail("read reviews", error);
    return (data ?? []).map(mapPublicReviewRow);
  },
  async stats() {
    const { data, error } = await db().from("review_stats").select("*").maybeSingle();
    if (error) fail("read review stats", error);
    return mapReviewStatsRow(data);
  },
};

/** Approved reviews and their stats for the public pages, read once per request. */
export const loadPublishedReviews = cache(async () => {
  const [reviews, stats] = await Promise.all([supabasePublicReviewStore.published(), supabasePublicReviewStore.stats()]);
  return { reviews, stats };
});

/** Number of reviews waiting for the artist (admin sidebar). */
export async function pendingReviewCount(): Promise<number> {
  const { count, error } = await db().from("reviews").select("id", { count: "exact", head: true }).eq("status", "pending");
  if (error) fail("count reviews", error);
  return count ?? 0;
}

let service: ReviewService | null = null;

export function reviewService(): ReviewService {
  service ??= createReviewService({
    store: supabaseReviewStore,
    loadConfig: () => supabaseAvailabilityData.loadConfig(),
    sendEmail: (message) => sendEmail(message),
    adminEmail: notificationEmail(process.env.ADMIN_EMAIL),
    appUrl: appUrl(),
  });
  return service;
}
