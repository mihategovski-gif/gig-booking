// Which limiter the routes use: the shared one in the database, except on the
// end-to-end test server, which asks for per-server memory limits so that test
// runs in the same hour do not use up each other's allowance. A production
// build ignores that request, like EMAIL_OUTBOX_FILE.
import { describe, expect, it } from "vitest";
import { memoryRateLimitsRequested } from "@/lib/rate-limit";

describe("memoryRateLimitsRequested", () => {
  it("is on only when RATE_LIMITS_IN_MEMORY is 1 and this is not a production build", () => {
    expect(memoryRateLimitsRequested({ RATE_LIMITS_IN_MEMORY: "1", NODE_ENV: "development" })).toBe(true);
    expect(memoryRateLimitsRequested({ RATE_LIMITS_IN_MEMORY: "1", NODE_ENV: "test" })).toBe(true);
    expect(memoryRateLimitsRequested({ RATE_LIMITS_IN_MEMORY: "1", NODE_ENV: "production" })).toBe(false);
    expect(memoryRateLimitsRequested({ RATE_LIMITS_IN_MEMORY: "true", NODE_ENV: "development" })).toBe(false);
    expect(memoryRateLimitsRequested({ RATE_LIMITS_IN_MEMORY: "", NODE_ENV: "development" })).toBe(false);
    expect(memoryRateLimitsRequested({ NODE_ENV: "development" })).toBe(false);
  });
});
