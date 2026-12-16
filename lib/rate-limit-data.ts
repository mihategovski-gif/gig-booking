// The routes' rate limiters, counted in the database through the server's
// Supabase client (migration 0013), so every server instance shares one count.
// The client key is stored only as an HMAC made with the Supabase secret key.
import "server-only";
import { db } from "./db";
import { createDbRateLimiter, createRateLimiter, memoryRateLimitsRequested, type RateLimiter, type RateLimitStore } from "./rate-limit";

const supabaseRateLimitStore: RateLimitStore = {
  async hit({ bucket, keyHash, limit, windowSeconds }) {
    const { data, error } = await db().rpc("rate_limit_hit", {
      p_bucket: bucket,
      p_key_hash: keyHash,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });
    if (error || typeof data !== "boolean") throw new Error("rate_limit_hit failed");
    return data;
  },
};

/**
 * A limit shared by every server instance; `bucket` names it in the database
 * (lowercase letters, digits, _). On the end-to-end test server only, counted
 * in this server's memory instead (memoryRateLimitsRequested).
 */
export function sharedRateLimiter(bucket: string, options: { limit: number; windowMs: number }): RateLimiter {
  if (memoryRateLimitsRequested()) return createRateLimiter(options);
  return createDbRateLimiter(bucket, options, {
    store: supabaseRateLimitStore,
    secret: () => process.env.SUPABASE_SECRET_KEY?.trim(),
  });
}
