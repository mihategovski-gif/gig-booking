// Per-IP rate limits (plan sections 8.1, 8.2, 14 and 24).
//
// The routes count in the database (createDbRateLimiter, migration 0013), so
// every server instance shares one count. The in-memory limiter is kept for
// tests. See README "Decisions".

import { createHmac } from "node:crypto";

/** POST /api/bookings: 5 requests per IP per hour [DEFAULT]. */
export const BOOKING_RATE_LIMIT = { limit: 5, windowMs: 60 * 60 * 1000 } as const;

/** POST /api/review/[token]: "rate limited like bookings" (plan section 8.1), counted separately. */
export const REVIEW_RATE_LIMIT = { limit: 5, windowMs: 60 * 60 * 1000 } as const;

/** POST /api/enquiries: "same rate limit as bookings" (plan sections 8.1 and 14), counted separately. */
export const ENQUIRY_RATE_LIMIT = { limit: 5, windowMs: 60 * 60 * 1000 } as const;

/** POST /api/bookings/[code]/manage-link: 10 per IP per hour [DEFAULT] (plan section 24, rule 6). */
export const CHANGE_LINK_RATE_LIMIT = { limit: 10, windowMs: 60 * 60 * 1000 } as const;

/** POST /api/bookings/[code]/cancel and /reschedule: 10 per IP per hour together [DEFAULT] (plan section 24). */
export const CLIENT_CHANGE_RATE_LIMIT = { limit: 10, windowMs: 60 * 60 * 1000 } as const;

export interface RateLimiter {
  /** Counts one request for `key`. Returns false when the limit is already reached. */
  hit(key: string): boolean | Promise<boolean>;
}

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
  /** Most keys remembered at once; the oldest are dropped first. */
  maxKeys?: number;
}): RateLimiter {
  const { limit, windowMs } = options;
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? 10_000;
  // Request times per key, oldest first. Map order = insertion order.
  const hits = new Map<string, number[]>();

  return {
    hit(key) {
      const at = now();
      const recent = (hits.get(key) ?? []).filter((t) => at - t < windowMs);
      hits.delete(key);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(at);
      hits.set(key, recent);
      while (hits.size > maxKeys) hits.delete(hits.keys().next().value!);
      return true;
    },
  };
}

/**
 * The client's IP address. Netlify sets x-nf-client-connection-ip itself, so
 * it cannot be forged; elsewhere the first x-forwarded-for entry, set by the
 * host's proxy (and by Next.js when running locally).
 */
export function clientIp(headers: Headers): string {
  const netlify = headers.get("x-nf-client-connection-ip")?.trim();
  if (netlify) return netlify;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return headers.get("x-real-ip")?.trim() || "unknown";
}

// ---------------------------------------------------------------------------
// Shared limits, counted in the database
// ---------------------------------------------------------------------------

/**
 * The end-to-end tests start their own dev server with RATE_LIMITS_IN_MEMORY=1,
 * so that runs in the same hour from the same computer do not use up each
 * other's allowance in the shared count. A production build ignores it (like
 * EMAIL_OUTBOX_FILE), so the live site can never switch its limits off.
 */
export function memoryRateLimitsRequested(env: Record<string, string | undefined> = process.env): boolean {
  return env.RATE_LIMITS_IN_MEMORY?.trim() === "1" && env.NODE_ENV !== "production";
}

/** Counts one request in the database (rate_limit_hit, migration 0013). */
export interface RateLimitStore {
  hit(args: { bucket: string; keyHash: string; limit: number; windowSeconds: number }): Promise<boolean>;
}

/**
 * The stored form of a client key (an IP address, or an admin address for the
 * sign-in link limit): HMAC-SHA256 with a server secret, in hex. A plain hash
 * of an IPv4 address could be reversed by trying them all; without the secret
 * this one cannot.
 */
export function rateLimitKeyHash(secret: string, key: string): string {
  return createHmac("sha256", secret).update(key).digest("hex");
}

/**
 * A limit shared by every server instance. Fixed windows of `windowMs`: the
 * count starts again at each window boundary, and every request is counted,
 * also refused ones. When the database cannot be reached the request is
 * allowed (a limit must not take the site down) and the failure is logged
 * without the key.
 */
export function createDbRateLimiter(
  bucket: string,
  options: { limit: number; windowMs: number },
  deps: { store: RateLimitStore; secret: () => string | undefined; log?: (line: string) => void },
): RateLimiter {
  const log = deps.log ?? ((line: string) => console.error(line));
  const windowSeconds = Math.max(1, Math.round(options.windowMs / 1000));
  return {
    async hit(key) {
      try {
        const secret = deps.secret();
        if (!secret) throw new Error("no secret for key hashes");
        return await deps.store.hit({ bucket, keyHash: rateLimitKeyHash(secret, key), limit: options.limit, windowSeconds });
      } catch {
        log(`rate limit (${bucket}): could not be checked, request allowed`);
        return true;
      }
    },
  };
}
