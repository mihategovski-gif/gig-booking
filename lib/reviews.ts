// Reviews (plan section 11): review links, submitting a review, moderation in
// admin, and what the public site shows.
//
// - The hourly job (lib/cron.ts, task 4) emails each accepted gig's client a
//   private link 24 hours after the gig. The link carries a random token
//   (32 bytes, base64url); the database keeps only its SHA-256 hash.
// - The link works while the booking is still accepted, has no review yet and
//   the gig ended at most review_link_days ago (settings).
// - A review is saved as pending and shown publicly only once the artist
//   approves it. The artist can hide it again and add a public reply, but can
//   never change the rating, text or display name (a database trigger).
//
// Every dependency is injected so the integration tests use the test database
// and a fake mailbox.

import { createHash, randomBytes } from "node:crypto";
import { DateTime } from "luxon";
import { z } from "zod";
import type { BookingStatus } from "./availability";
import type { AvailabilityConfig } from "./availability-service";
import { describeEmailFailure, sendToAdmins, type EmailSender } from "./email";
import { newReviewArtistEmail, type Locale } from "./email-templates";
import { DISPLAY_NAME_MAX, REVIEW_BODY_MAX } from "./review-limits";
import type { ActId } from "./types";

// ---------------------------------------------------------------------------
// Tokens and pure helpers
// ---------------------------------------------------------------------------

/** Review requests go out this long after the gig ends (section 11, step 1). */
export const REVIEW_REQUEST_DELAY_HOURS = 24;
export { DISPLAY_NAME_MAX, REVIEW_BODY_MAX } from "./review-limits";
export const REPLY_MAX = 1000;

/** 32 random bytes as base64url: 43 characters. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function generateReviewToken(): string {
  return randomBytes(32).toString("base64url");
}

/** What the database stores (bookings.review_token_hash): SHA-256, hex. */
export function hashReviewToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A token as it arrives in a link; null when it cannot be one (no database lookup needed). */
export function normaliseReviewToken(raw: string): string | null {
  const token = raw.trim();
  return TOKEN.test(token) ? token : null;
}

export const reviewPath = (locale: Locale, token: string) => `/${locale}/review/${token}`;

/** The last moment the link works. */
export function reviewLinkExpiresAt(end: DateTime, reviewLinkDays: number): DateTime {
  return end.plus({ days: reviewLinkDays }).toUTC();
}

/**
 * The display name suggested on the form: first name and last initial
 * ("Ana Petrovska" -> "Ana P.", "Ана Петровска" -> "Ана П."). One word stays as is.
 */
export function suggestDisplayName(clientName: string): string {
  const words = clientName.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = words[0];
  const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : null;
  const name = last ? `${first} ${last.toLocaleUpperCase()}.` : first;
  return Array.from(name).slice(0, DISPLAY_NAME_MAX).join("");
}

/** POST /api/review/[token] body (the honeypot is checked before this). */
export const reviewSubmissionSchema = z.object({
  rating: z.number().int("Choose 1 to 5 stars").min(1, "Choose 1 to 5 stars").max(5, "Choose 1 to 5 stars"),
  body: z.string().trim().min(1, "Write a few words").max(REVIEW_BODY_MAX, `At most ${REVIEW_BODY_MAX} characters`),
  displayName: z.string().trim().min(1, "Enter a name").max(DISPLAY_NAME_MAX, `At most ${DISPLAY_NAME_MAX} characters`),
});

export type ReviewSubmission = z.output<typeof reviewSubmissionSchema>;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ReviewStatus = "pending" | "approved" | "hidden";

/** The booking a review link belongs to. */
export interface ReviewLinkBooking {
  id: string;
  code: string;
  status: BookingStatus;
  locale: Locale;
  actIds: ActId[];
  start: DateTime;
  end: DateTime;
  eventType: string;
  venueName: string;
  clientName: string;
  hasReview: boolean;
}

export type ReviewLinkState =
  | { valid: true; booking: ReviewLinkBooking; displayName: string; expiresAt: DateTime }
  | { valid: false; reason: "unknown" | "used" | "expired" | "not_accepted" };

/** A review as admin sees it. */
export interface AdminReview {
  id: string;
  bookingId: string;
  code: string;
  rating: number;
  body: string;
  displayName: string;
  status: ReviewStatus;
  artistReply: string | null;
  createdAt: DateTime;
  decidedAt: DateTime | null;
  clientName: string;
  eventType: string;
  start: DateTime;
  end: DateTime;
  actIds: ActId[];
}

/** An approved review as the public site shows it: never an email, phone or address. */
export interface PublicReview {
  id: string;
  rating: number;
  body: string;
  displayName: string;
  artistReply: string | null;
  createdAt: DateTime;
  eventType: string;
  /** The gig's start; only its month is shown. */
  gigStart: DateTime;
  actIds: ActId[];
}

export interface ReviewStats {
  count: number;
  /** One decimal; null without reviews. */
  average: number | null;
}

export type SubmitResult = { result: "created"; id: string } | { result: "exists" } | { result: "invalid" };

export interface ReviewStore {
  findByTokenHash(hash: string): Promise<ReviewLinkBooking | null>;
  /** submit_review (migration 0007): one transaction. */
  submit(hash: string, input: ReviewSubmission, now: DateTime): Promise<SubmitResult>;
  listForAdmin(): Promise<AdminReview[]>;
  getForAdmin(id: string): Promise<AdminReview | null>;
  /** Returns false when there is no such review. */
  setStatus(id: string, status: "approved" | "hidden", now: DateTime): Promise<boolean>;
  setReply(id: string, reply: string | null): Promise<boolean>;
}

export interface PublicReviewStore {
  /** published_reviews, newest first. */
  published(limit?: number): Promise<PublicReview[]>;
  /** review_stats. */
  stats(): Promise<ReviewStats>;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface ReviewServiceDeps {
  store: ReviewStore;
  loadConfig(): Promise<AvailabilityConfig>;
  sendEmail: EmailSender;
  /** The ADMIN_EMAIL addresses: each receives the "new review" email; none when empty. */
  adminEmails: readonly string[];
  appUrl: string;
  now?: () => DateTime;
  log?: (line: string) => void;
}

export type AdminReviewResult = { ok: true; review: AdminReview } | { ok: false; status: 404; error: "not_found" };

export function createReviewService(deps: ReviewServiceDeps) {
  const now = deps.now ?? (() => DateTime.utc());
  const log = deps.log ?? ((line: string) => console.error(line));

  /** Whether the link works, and for which gig. Unknown-shaped tokens never reach the database. */
  async function linkState(rawToken: string): Promise<ReviewLinkState> {
    const token = normaliseReviewToken(rawToken);
    if (!token) return { valid: false, reason: "unknown" };
    const booking = await deps.store.findByTokenHash(hashReviewToken(token));
    if (!booking) return { valid: false, reason: "unknown" };
    if (booking.hasReview) return { valid: false, reason: "used" };
    if (booking.status !== "accepted") return { valid: false, reason: "not_accepted" };
    const config = await deps.loadConfig();
    const expiresAt = reviewLinkExpiresAt(booking.end, config.settings.reviewLinkDays);
    if (now() > expiresAt) return { valid: false, reason: "expired" };
    // Acts in the settings order, as everywhere else on the site.
    const order = config.acts.map((a) => a.id);
    const actIds = [...booking.actIds].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return { valid: true, booking: { ...booking, actIds }, displayName: suggestDisplayName(booking.clientName), expiresAt };
  }

  async function reload(id: string): Promise<AdminReview> {
    const review = await deps.store.getForAdmin(id);
    if (!review) throw new Error("Review disappeared");
    return review;
  }

  return {
    linkState,

    /**
     * Saves the review as pending (the database checks the link again, in the
     * same transaction as the insert) and emails the artist. The email never
     * fails the submission.
     */
    async submit(rawToken: string, input: ReviewSubmission): Promise<SubmitResult> {
      const token = normaliseReviewToken(rawToken);
      if (!token) return { result: "invalid" };
      const result = await deps.store.submit(hashReviewToken(token), input, now());
      if (result.result !== "created") return result;

      if (deps.adminEmails.length > 0) {
        try {
          const [review, config] = await Promise.all([deps.store.getForAdmin(result.id), deps.loadConfig()]);
          if (review) {
            const content = newReviewArtistEmail(review, { appUrl: deps.appUrl, zone: config.settings.timezone, acts: config.acts });
            await sendToAdmins(deps.sendEmail, deps.adminEmails, content, `review-${result.id}-new`, "artist: new review", log);
          }
        } catch (error) {
          log(describeEmailFailure("artist: new review", error));
        }
      }
      return result;
    },

    list(): Promise<AdminReview[]> {
      return deps.store.listForAdmin();
    },

    async approve(id: string): Promise<AdminReviewResult> {
      if (!(await deps.store.setStatus(id, "approved", now()))) return { ok: false, status: 404, error: "not_found" };
      return { ok: true, review: await reload(id) };
    },

    async hide(id: string): Promise<AdminReviewResult> {
      if (!(await deps.store.setStatus(id, "hidden", now()))) return { ok: false, status: 404, error: "not_found" };
      return { ok: true, review: await reload(id) };
    },

    /** Sets or (with an empty text) removes the artist's public reply. */
    async reply(id: string, text: string | null | undefined): Promise<AdminReviewResult> {
      const reply = text?.trim() ? text.trim() : null;
      if (!(await deps.store.setReply(id, reply))) return { ok: false, status: 404, error: "not_found" };
      return { ok: true, review: await reload(id) };
    },
  };
}

export type ReviewService = ReturnType<typeof createReviewService>;

// ---------------------------------------------------------------------------
// Admin view helpers
// ---------------------------------------------------------------------------

/** Admin Reviews page: pending (oldest first), then published and hidden (newest first). */
export function splitReviews(reviews: AdminReview[]) {
  const newest = (a: AdminReview, b: AdminReview) => b.createdAt.toMillis() - a.createdAt.toMillis();
  return {
    pending: reviews.filter((r) => r.status === "pending").sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis()),
    approved: reviews.filter((r) => r.status === "approved").sort(newest),
    hidden: reviews.filter((r) => r.status === "hidden").sort(newest),
  };
}
