// Admin sign-in (plan section 8.2): Supabase Auth magic links for the single
// ADMIN_EMAIL, and the session check every admin page and route runs.
//
// Supabase Auth is called through its REST API (the same endpoints
// @supabase/supabase-js uses) so the server controls every cookie: the login
// response must look the same whether or not the email matched, cookies
// included. Used by the proxy (session refresh), the route handlers and the
// pages; nothing here reaches the browser.
//
// Session: two httpOnly cookies hold Supabase's access token (1 hour) and
// refresh token. The proxy refreshes the access token on admin requests. A
// session ends 7 days [DEFAULT] after the sign-in, whatever the refreshes.

export const ACCESS_COOKIE = "gb_admin_access";
export const REFRESH_COOKIE = "gb_admin_refresh";
/** PKCE code verifier between asking for a link and opening it (same browser). */
export const PKCE_COOKIE = "gb_admin_pkce";
export const PKCE_COOKIE_PATH = "/admin/auth";

/** Sessions expire this long after sign-in [DEFAULT]. */
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
/** Magic links last one hour in Supabase by default; the verifier cookie too. */
export const PKCE_MAX_AGE_SECONDS = 60 * 60;
/** Refresh the access token when it has less than this left. */
const REFRESH_MARGIN_SECONDS = 60;

// ---------------------------------------------------------------------------
// Emails (rules 1, 2 and 7)
// ---------------------------------------------------------------------------

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The admin addresses in ADMIN_EMAIL, which may list several separated by
 * commas (owner's decision, see README "Decisions"). Normalized, empty entries
 * dropped, duplicates removed, order kept.
 */
export function adminEmailList(adminEmail: string | null | undefined): string[] {
  const list = (adminEmail ?? "").split(",").map(normalizeEmail).filter((e) => e !== "");
  return [...new Set(list)];
}

/** The address that receives the artist's notifications: the first one in ADMIN_EMAIL. */
export function notificationEmail(adminEmail: string | null | undefined): string | null {
  return adminEmailList(adminEmail)[0] ?? null;
}

/**
 * The only check that decides admin access: the candidate equals one of the
 * ADMIN_EMAIL addresses. An empty ADMIN_EMAIL matches nothing.
 */
export function isAdminEmail(candidate: string | null | undefined, adminEmail: string | null | undefined): boolean {
  if (candidate == null) return false;
  const email = normalizeEmail(candidate);
  return email !== "" && adminEmailList(adminEmail).includes(email);
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** Payload of a JWT without checking its signature. Only for tokens Supabase has just vouched for, or for timing. */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    const value = JSON.parse(json);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * When the user signed in, in seconds since 1970. Supabase keeps the sign-in
 * method and time in the `amr` claim across refreshes.
 */
export function signedInAt(token: string): number | null {
  const payload = decodeJwtPayload(token);
  const amr = Array.isArray(payload?.amr) ? (payload.amr as { timestamp?: unknown }[]) : [];
  const times = amr.map((a) => a?.timestamp).filter((t): t is number => typeof t === "number");
  return times.length > 0 ? Math.min(...times) : null;
}

/** Seconds left of the 7-day session, 0 when it is over or unknown. */
export function sessionSecondsLeft(token: string, nowSeconds: number): number {
  const since = signedInAt(token);
  if (since == null) return 0;
  return Math.max(0, Math.floor(since + SESSION_MAX_AGE_SECONDS - nowSeconds));
}

function expiresSoon(token: string, nowSeconds: number): boolean {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp !== "number" || exp - nowSeconds < REFRESH_MARGIN_SECONDS;
}

// ---------------------------------------------------------------------------
// Supabase Auth (GoTrue) REST client
// ---------------------------------------------------------------------------

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  email: string | null;
}

export class AuthApiError extends Error {
  constructor(
    readonly status: number,
    /** Supabase's error_code, e.g. "email_address_not_authorized", "over_email_send_rate_limit". */
    readonly code: string,
  ) {
    super(`Supabase Auth refused the request (${code || "error"}, HTTP ${status})`);
    this.name = "AuthApiError";
  }
}

export interface AuthApi {
  /** Asks Supabase to email a magic link. Never creates a user (rule 6). */
  sendMagicLink(email: string, codeChallenge: string, redirectTo: string): Promise<void>;
  /** The link was opened: trade its code and our verifier for a session. */
  exchangeCode(authCode: string, codeVerifier: string): Promise<AuthSession>;
  /** A link carrying a token hash (custom email template, or generated by the tests). */
  verifyTokenHash(tokenHash: string, type: "magiclink" | "email"): Promise<AuthSession>;
  refresh(refreshToken: string): Promise<AuthSession>;
  /** The user's email if Supabase accepts the access token (signature, expiry, session not signed out). */
  userEmail(accessToken: string): Promise<string | null>;
  /** Ends this session at Supabase. */
  logout(accessToken: string): Promise<void>;
}

export function createAuthApi(options: { url: string; apiKey: string; fetch?: typeof fetch }): AuthApi {
  const base = `${options.url.replace(/\/+$/, "")}/auth/v1`;
  const doFetch = options.fetch ?? fetch;

  async function call(path: string, init: { method: string; body?: unknown; token?: string }): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method: init.method,
        headers: {
          apikey: options.apiKey,
          "Content-Type": "application/json",
          ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
    } catch {
      throw new AuthApiError(0, "network_error");
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = typeof data.error_code === "string" ? data.error_code : typeof data.error === "string" ? data.error : "";
      throw new AuthApiError(res.status, code);
    }
    return data;
  }

  function session(data: Record<string, unknown>): AuthSession {
    const accessToken = typeof data.access_token === "string" ? data.access_token : "";
    const refreshToken = typeof data.refresh_token === "string" ? data.refresh_token : "";
    if (!accessToken || !refreshToken) throw new AuthApiError(500, "no_session");
    const user = data.user as { email?: unknown } | undefined;
    return { accessToken, refreshToken, email: typeof user?.email === "string" ? user.email : null };
  }

  return {
    async sendMagicLink(email, codeChallenge, redirectTo) {
      await call(`/otp?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: "POST",
        body: { email, create_user: false, code_challenge: codeChallenge, code_challenge_method: "s256", data: {} },
      });
    },
    async exchangeCode(authCode, codeVerifier) {
      return session(await call("/token?grant_type=pkce", { method: "POST", body: { auth_code: authCode, code_verifier: codeVerifier } }));
    },
    async verifyTokenHash(tokenHash, type) {
      return session(await call("/verify", { method: "POST", body: { type, token_hash: tokenHash } }));
    },
    async refresh(refreshToken) {
      return session(await call("/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: refreshToken } }));
    },
    async userEmail(accessToken) {
      try {
        const user = await call("/user", { method: "GET", token: accessToken });
        return typeof user.email === "string" ? user.email : null;
      } catch {
        return null;
      }
    },
    async logout(accessToken) {
      await call("/logout?scope=local", { method: "POST", token: accessToken }).catch(() => {});
    },
  };
}

/** The Supabase Auth client for this server, from the environment. */
export function authApiFromEnv(env: Record<string, string | undefined> = process.env): AuthApi {
  const url = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const apiKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !apiKey) throw new Error("NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set");
  return createAuthApi({ url, apiKey });
}

// ---------------------------------------------------------------------------
// The per-request check (rule 7)
// ---------------------------------------------------------------------------

/**
 * Whether this access token belongs to a live Supabase session of ADMIN_EMAIL
 * that started less than 7 days ago. Supabase checks the token itself on every
 * call, so a forged, expired or signed-out token is refused.
 */
export async function hasAdminAccess(
  accessToken: string | null | undefined,
  deps: { auth: Pick<AuthApi, "userEmail">; adminEmail: string | null | undefined; nowSeconds?: number },
): Promise<boolean> {
  if (!accessToken || adminEmailList(deps.adminEmail).length === 0) return false;
  const email = await deps.auth.userEmail(accessToken);
  if (!isAdminEmail(email, deps.adminEmail)) return false;
  return sessionSecondsLeft(accessToken, deps.nowSeconds ?? Date.now() / 1000) > 0;
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export interface CookieToSet {
  name: string;
  value: string;
  options: { httpOnly: true; sameSite: "lax"; secure: boolean; path: string; maxAge: number };
}

/** Cookies are marked Secure whenever the site runs on https. */
export function secureCookies(appUrl: string | undefined): boolean {
  return (appUrl ?? "").trim().startsWith("https://");
}

export function sessionCookies(s: Pick<AuthSession, "accessToken" | "refreshToken">, secure: boolean, nowSeconds: number): CookieToSet[] {
  const maxAge = sessionSecondsLeft(s.accessToken, nowSeconds);
  const options = { httpOnly: true as const, sameSite: "lax" as const, secure, path: "/", maxAge };
  return [
    { name: ACCESS_COOKIE, value: s.accessToken, options },
    { name: REFRESH_COOKIE, value: s.refreshToken, options },
  ];
}

export function clearedSessionCookies(secure: boolean): CookieToSet[] {
  const options = { httpOnly: true as const, sameSite: "lax" as const, secure, path: "/", maxAge: 0 };
  return [
    { name: ACCESS_COOKIE, value: "", options },
    { name: REFRESH_COOKIE, value: "", options },
  ];
}

export function pkceCookie(verifier: string, secure: boolean): CookieToSet {
  return {
    name: PKCE_COOKIE,
    value: verifier,
    options: { httpOnly: true, sameSite: "lax", secure, path: PKCE_COOKIE_PATH, maxAge: PKCE_MAX_AGE_SECONDS },
  };
}

// ---------------------------------------------------------------------------
// Refresh (proxy)
// ---------------------------------------------------------------------------

export type RefreshOutcome =
  | { action: "none" }
  | { action: "set"; session: AuthSession }
  | { action: "clear" };

/**
 * Decides what the proxy does with the session cookies of an admin request:
 * nothing while the access token is fresh, a refresh when it is about to
 * expire, and sign-out when the refresh token is refused or the 7 days are over.
 * A network failure changes nothing (the request is then refused as usual).
 */
export async function refreshSession(
  tokens: { access?: string; refresh?: string },
  deps: { auth: Pick<AuthApi, "refresh" | "logout">; nowSeconds: number },
): Promise<RefreshOutcome> {
  if (!tokens.refresh) return { action: "none" };
  if (tokens.access && !expiresSoon(tokens.access, deps.nowSeconds)) {
    return sessionSecondsLeft(tokens.access, deps.nowSeconds) > 0 ? { action: "none" } : { action: "clear" };
  }
  try {
    const session = await deps.auth.refresh(tokens.refresh);
    if (sessionSecondsLeft(session.accessToken, deps.nowSeconds) <= 0) {
      await deps.auth.logout(session.accessToken);
      return { action: "clear" };
    }
    return { action: "set", session };
  } catch (error) {
    return error instanceof AuthApiError && error.status >= 400 && error.status < 500 ? { action: "clear" } : { action: "none" };
  }
}
