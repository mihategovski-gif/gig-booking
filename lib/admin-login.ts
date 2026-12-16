// POST /api/admin/login (plan section 8.2, rules 2 to 6).
//
// The answer is the same for every email address: 200 { "ok": true } and a
// PKCE verifier cookie, built the same way whether or not a link is sent.
// Asking Supabase for the link happens after the response is sent (`defer`),
// so the time taken does not reveal a match either.

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { AuthApiError, isAdminEmail, normalizeEmail, pkceCookie, type AuthApi, type CookieToSet } from "./admin-auth";
import type { RateLimiter } from "./rate-limit";

/** 5 login requests per IP per 15 minutes [DEFAULT]. */
export const LOGIN_RATE_LIMIT = { limit: 5, windowMs: 15 * 60 * 1000 } as const;
/** At most one sign-in link per minute to each admin address [DEFAULT]. */
export const LINK_RATE_LIMIT = { limit: 1, windowMs: 60 * 1000 } as const;

export const NEUTRAL_LOGIN_BODY = { ok: true } as const;

const loginSchema = z.object({ email: z.string().trim().min(3).max(320).email() });

const VERIFIER = /^[A-Za-z0-9_-]{43,128}$/;

export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export interface LoginResult {
  status: number;
  body: unknown;
  cookies: CookieToSet[];
}

export function handleAdminLogin(
  input: { body: unknown; ip: string; existingVerifier?: string },
  deps: {
    adminEmail: string | null | undefined;
    auth: Pick<AuthApi, "sendMagicLink">;
    /** Absolute URL of /admin/auth/callback. */
    redirectTo: string;
    secure: boolean;
    ipLimiter: RateLimiter;
    linkLimiter: RateLimiter;
    /** Runs work after the response is sent (Next.js `after`). */
    defer: (work: () => Promise<void>) => void;
    log?: (line: string) => void;
  },
): LoginResult {
  const log = deps.log ?? ((line: string) => console.error(line));
  const parsed = loginSchema.safeParse(input.body);
  if (!parsed.success) {
    // Malformed input says nothing about the admin address.
    return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(parsed.error).fieldErrors }, cookies: [] };
  }

  // A verifier already in this browser is kept, so a second request within the
  // minute (no new link) does not invalidate the link already sent.
  const verifier = input.existingVerifier && VERIFIER.test(input.existingVerifier) ? input.existingVerifier : randomBytes(32).toString("base64url");
  const neutral: LoginResult = { status: 200, body: NEUTRAL_LOGIN_BODY, cookies: [pkceCookie(verifier, deps.secure)] };

  // Everything else happens after the response, for every address alike: the
  // limits are counted in the database, and a lookup made only for admin
  // addresses must not change how long the answer takes.
  const email = parsed.data.email;
  deps.defer(async () => {
    if (!(await deps.ipLimiter.hit(input.ip))) return;
    if (!isAdminEmail(email, deps.adminEmail)) return;
    // The address as typed, normalized: it is one of the ADMIN_EMAIL addresses.
    const adminEmail = normalizeEmail(email);
    if (!(await deps.linkLimiter.hit(adminEmail))) return;
    try {
      await deps.auth.sendMagicLink(adminEmail, codeChallenge(verifier), deps.redirectTo);
      log("admin login: sign-in link requested from Supabase");
    } catch (error) {
      const reason = error instanceof AuthApiError ? `${error.code || "error"}, HTTP ${error.status}` : "unexpected error";
      log(`admin login: Supabase did not send the sign-in link (${reason})`);
    }
  });
  return neutral;
}
