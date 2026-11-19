// POST /api/cron/hourly (plan section 8.3): the shared-secret check and the
// response, separate from the Next.js route so it can be tested directly.
//
// The caller sends `Authorization: Bearer <CRON_SECRET>`. The secret is
// compared in constant time. Without a CRON_SECRET of at least 32 characters
// on the server the route refuses every call, so an unset variable can never
// leave the job open.

import { createHash, timingSafeEqual } from "node:crypto";
import type { ApiResult } from "./availability-api";
import type { HourlyJob } from "./cron";

export const MIN_CRON_SECRET_LENGTH = 32;

export type CronAuth = "ok" | "unauthorized" | "not_configured";

export function checkCronAuth(authorization: string | null, secret: string | undefined): CronAuth {
  const expected = secret?.trim() ?? "";
  if (expected.length < MIN_CRON_SECRET_LENGTH) return "not_configured";
  const match = /^Bearer\s+(.+)$/i.exec(authorization?.trim() ?? "");
  if (!match) return "unauthorized";
  // Hashing first gives both sides the same length, so the comparison leaks nothing about it.
  const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();
  return timingSafeEqual(digest(match[1].trim()), digest(expected)) ? "ok" : "unauthorized";
}

export async function handleCronRequest(
  input: { authorization: string | null },
  deps: { secret: string | undefined; getJob: () => Pick<HourlyJob, "run">; log?: (line: string) => void },
): Promise<ApiResult> {
  const log = deps.log ?? ((line: string) => console.error(line));
  const auth = checkCronAuth(input.authorization, deps.secret);
  if (auth === "not_configured") {
    log(`hourly job: refused, CRON_SECRET is not set on the server (or shorter than ${MIN_CRON_SECRET_LENGTH} characters)`);
    return { status: 503, body: { error: "cron_not_configured" } };
  }
  if (auth === "unauthorized") return { status: 401, body: { error: "unauthorized" } };

  try {
    const outcome = await deps.getJob().run();
    if (outcome.status === "already_running") return { status: 409, body: { error: "already_running" } };
    return { status: outcome.report.ok ? 200 : 500, body: outcome.report as unknown as Record<string, unknown> };
  } catch (error) {
    // Only reached when the database cannot even start the run.
    log(`hourly job: could not start (${error instanceof Error ? error.message.slice(0, 200) : "unknown error"})`);
    return { status: 503, body: { error: "job_unavailable" } };
  }
}
