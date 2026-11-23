// Per-IP rate limits (plan sections 8.1 and 14).
//
// Kept in the server's memory: each server instance counts on its own, and a
// restart starts from zero. See README "Decisions".

/** POST /api/bookings: 5 requests per IP per hour [DEFAULT]. */
export const BOOKING_RATE_LIMIT = { limit: 5, windowMs: 60 * 60 * 1000 } as const;

/** POST /api/review/[token]: "rate limited like bookings" (plan section 8.1), counted separately. */
export const REVIEW_RATE_LIMIT = { limit: 5, windowMs: 60 * 60 * 1000 } as const;

/** POST /api/enquiries: "same rate limit as bookings" (plan sections 8.1 and 14), counted separately. */
export const ENQUIRY_RATE_LIMIT = { limit: 5, windowMs: 60 * 60 * 1000 } as const;

export interface RateLimiter {
  /** Counts one request for `key`. Returns false when the limit is already reached (the request is not counted). */
  hit(key: string): boolean;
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
