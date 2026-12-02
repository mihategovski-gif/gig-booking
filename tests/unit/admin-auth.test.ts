// Admin sign-in rules (plan section 8.2) and the admin access tests of section 16:
// a non-admin email sends nothing and gets the same response as the admin
// email; the comparison ignores case and surrounding spaces; the login rate
// limit triggers. (Every admin route refusing other sessions: admin-routes.test.ts.)
import { describe, expect, it } from "vitest";
import {
  ACCESS_COOKIE,
  adminEmailList,
  AuthApiError,
  createAuthApi,
  hasAdminAccess,
  isAdminEmail,
  normalizeEmail,
  notificationEmail,
  PKCE_COOKIE,
  refreshSession,
  REFRESH_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  sessionCookies,
  signedInAt,
} from "@/lib/admin-auth";
import { codeChallenge, handleAdminLogin, LINK_RATE_LIMIT, LOGIN_RATE_LIMIT, NEUTRAL_LOGIN_BODY } from "@/lib/admin-login";
import { createRateLimiter } from "@/lib/rate-limit";

const ADMIN = "Artist@Example.test";
const NOW = 1_800_000_000; // seconds

/** An unsigned JWT-shaped token; Supabase (faked here) is what vouches for it. */
function token(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "ES256" })}.${b64(claims)}.sig`;
}
const adminToken = (signedIn = NOW - 3600, exp = NOW + 3600) =>
  token({ email: ADMIN.toLowerCase(), exp, amr: [{ method: "otp", timestamp: signedIn }] });

function loginEnv(options: { clock?: { t: number }; adminEmail?: string } = {}) {
  const clock = options.clock ?? { t: 0 };
  const sent: { email: string; challenge: string; redirectTo: string }[] = [];
  const deferred: (() => Promise<void>)[] = [];
  const logs: string[] = [];
  const deps = {
    adminEmail: options.adminEmail ?? ADMIN,
    auth: {
      async sendMagicLink(email: string, challenge: string, redirectTo: string) {
        sent.push({ email, challenge, redirectTo });
      },
    },
    redirectTo: "https://booking.example.test/admin/auth/callback",
    secure: true,
    ipLimiter: createRateLimiter({ ...LOGIN_RATE_LIMIT, now: () => clock.t }),
    linkLimiter: createRateLimiter({ ...LINK_RATE_LIMIT, now: () => clock.t }),
    defer: (work: () => Promise<void>) => void deferred.push(work),
    log: (line: string) => logs.push(line),
  };
  return {
    deps,
    sent,
    logs,
    clock,
    async login(email: string, ip = "203.0.113.5", existingVerifier?: string) {
      const result = handleAdminLogin({ body: { email }, ip, existingVerifier }, deps);
      while (deferred.length) await deferred.shift()!();
      return result;
    },
  };
}

/** The response with the random verifier blanked out: what must be identical. */
function shape(r: ReturnType<typeof handleAdminLogin>) {
  return {
    status: r.status,
    body: r.body,
    cookies: r.cookies.map((c) => ({ name: c.name, options: c.options, valueLength: c.value.length, valueChars: /^[A-Za-z0-9_-]+$/.test(c.value) })),
  };
}

describe("admin email comparison (rules 2 and 7)", () => {
  it("ignores letter case and surrounding spaces on both sides", () => {
    expect(isAdminEmail("  artist@EXAMPLE.test ", ADMIN)).toBe(true);
    expect(isAdminEmail("artist@example.test", ` ${ADMIN.toUpperCase()}  `)).toBe(true);
    expect(normalizeEmail("  A@B.C ")).toBe("a@b.c");
  });
  it("refuses other addresses, near misses and an empty ADMIN_EMAIL", () => {
    expect(isAdminEmail("artist@example.test.evil", ADMIN)).toBe(false);
    expect(isAdminEmail("art ist@example.test", ADMIN)).toBe(false);
    expect(isAdminEmail("someone@example.test", ADMIN)).toBe(false);
    expect(isAdminEmail(null, ADMIN)).toBe(false);
    expect(isAdminEmail("", "")).toBe(false);
    expect(isAdminEmail("a@b.c", undefined)).toBe(false);
  });
});

describe("several admin addresses in ADMIN_EMAIL (comma-separated)", () => {
  const TWO = ` ${ADMIN} , Manager@Example.test `;

  it("lists them normalized, in order, without blanks or duplicates", () => {
    expect(adminEmailList(TWO)).toEqual(["artist@example.test", "manager@example.test"]);
    expect(adminEmailList("a@b.c,, A@B.C ,")).toEqual(["a@b.c"]);
    expect(adminEmailList(" , ")).toEqual([]);
    expect(adminEmailList(undefined)).toEqual([]);
  });
  it("lets each of them in, and nothing else", () => {
    expect(isAdminEmail("artist@example.test", TWO)).toBe(true);
    expect(isAdminEmail(" MANAGER@example.test", TWO)).toBe(true);
    expect(isAdminEmail("someone@example.test", TWO)).toBe(false);
    expect(isAdminEmail(TWO, TWO)).toBe(false); // the whole list is not an address
    expect(isAdminEmail("", " , ")).toBe(false);
  });
  it("sends notifications to the first address only", () => {
    expect(notificationEmail(TWO)).toBe("artist@example.test");
    expect(notificationEmail(ADMIN)).toBe("artist@example.test");
    expect(notificationEmail("")).toBeNull();
  });
  it("sends the sign-in link to the address that asked, one per minute per address", async () => {
    const env = loginEnv({ adminEmail: TWO });
    await env.login("MANAGER@example.test", "192.0.2.20");
    await env.login(ADMIN, "192.0.2.21"); // the other admin is not held back by the first
    await env.login("manager@example.test", "192.0.2.22"); // within the minute: no second link
    expect(env.sent.map((s) => s.email)).toEqual(["manager@example.test", "artist@example.test"]);
  });
  it("accepts a live session of either address", async () => {
    for (const email of ["artist@example.test", "manager@example.test"]) {
      expect(await hasAdminAccess(adminToken(), { auth: { userEmail: async () => email }, adminEmail: TWO, nowSeconds: NOW })).toBe(true);
    }
  });
});

describe("POST /api/admin/login (rules 3 to 6)", () => {
  it("a non-admin email sends no email and gets exactly the admin's response", async () => {
    const env = loginEnv();
    const other = await env.login("someone@example.test", "198.51.100.1");
    expect(env.sent).toEqual([]);
    const admin = await env.login(ADMIN, "198.51.100.2");
    expect(env.sent).toHaveLength(1);

    expect(shape(other)).toEqual(shape(admin));
    expect(other.status).toBe(200);
    expect(other.body).toEqual(NEUTRAL_LOGIN_BODY);
    expect(other.cookies.map((c) => c.name)).toEqual([PKCE_COOKIE]);
    // Nothing in the answer names or hints at the admin address.
    expect(JSON.stringify(other)).not.toMatch(/artist@example/i);
    expect(JSON.stringify(admin)).not.toMatch(/artist@example/i);
  });

  it("matches the admin address whatever its case and surrounding spaces, and sends to ADMIN_EMAIL", async () => {
    const env = loginEnv();
    await env.login("   ARTIST@example.TEST  ");
    expect(env.sent).toEqual([
      expect.objectContaining({ email: ADMIN.toLowerCase(), redirectTo: "https://booking.example.test/admin/auth/callback" }),
    ]);
  });

  it("sends Supabase the challenge of the verifier it stores in the browser (PKCE), never the verifier", async () => {
    const env = loginEnv();
    const r = await env.login(ADMIN);
    const verifier = r.cookies[0].value;
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(env.sent[0].challenge).toBe(codeChallenge(verifier));
    expect(env.sent[0].challenge).not.toBe(verifier);
    expect(r.cookies[0].options).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true, path: "/admin/auth" });
  });

  it("keeps a verifier the browser already has, so an earlier link stays valid", async () => {
    const env = loginEnv();
    const first = (await env.login(ADMIN)).cookies[0].value;
    env.clock.t += 61_000;
    const second = await env.login(ADMIN, "203.0.113.5", first);
    expect(second.cookies[0].value).toBe(first);
    expect(env.sent.map((s) => s.challenge)).toEqual([codeChallenge(first), codeChallenge(first)]);
  });

  it("rate limit: the 6th request from one IP within 15 minutes sends nothing and answers the same", async () => {
    const env = loginEnv();
    const ip = "192.0.2.77";
    const answers = [];
    for (let i = 0; i < 5; i++) {
      answers.push(await env.login(`someone${i}@example.test`, ip));
      env.clock.t += 61_000;
    }
    const limited = await env.login(ADMIN, ip);
    expect(env.sent).toEqual([]); // the admin address was the 6th request: refused silently
    expect(shape(limited)).toEqual(shape(answers[0]));

    // Another IP is not affected; the same IP works again after 15 minutes.
    await env.login(ADMIN, "192.0.2.78");
    expect(env.sent).toHaveLength(1);
    env.clock.t += 15 * 60_000;
    await env.login(ADMIN, ip);
    expect(env.sent).toHaveLength(2);
  });

  it("sends at most one link per minute to the admin address, from any IP", async () => {
    const env = loginEnv();
    const first = await env.login(ADMIN, "192.0.2.1");
    const second = await env.login(ADMIN, "192.0.2.2");
    expect(env.sent).toHaveLength(1);
    expect(shape(second)).toEqual(shape(first));
    env.clock.t += LINK_RATE_LIMIT.windowMs;
    await env.login(ADMIN, "192.0.2.3");
    expect(env.sent).toHaveLength(2);
  });

  it("logs a refused link without the address", async () => {
    const env = loginEnv();
    const result = handleAdminLogin(
      { body: { email: ADMIN }, ip: "192.0.2.9" },
      {
        adminEmail: ADMIN,
        auth: {
          async sendMagicLink() {
            throw new AuthApiError(400, "email_address_not_authorized");
          },
        },
        redirectTo: "https://x/admin/auth/callback",
        secure: false,
        ipLimiter: createRateLimiter(LOGIN_RATE_LIMIT),
        linkLimiter: createRateLimiter(LINK_RATE_LIMIT),
        defer: (work) => void work(),
        log: (line) => env.logs.push(line),
      },
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(result.status).toBe(200);
    expect(env.logs).toEqual(["admin login: Supabase did not send the sign-in link (email_address_not_authorized, HTTP 400)"]);
  });

  it("400 for a body without a valid email (says nothing about the admin)", async () => {
    const env = loginEnv();
    for (const body of [null, {}, { email: "" }, { email: "not-an-email" }, { email: 42 }]) {
      const r = handleAdminLogin({ body, ip: "192.0.2.10" }, env.deps);
      expect(r.status).toBe(400);
      expect(r.cookies).toEqual([]);
    }
    expect(env.sent).toEqual([]);
  });
});

describe("the per-request session check (rules 7 and 8)", () => {
  const supabase = (email: string | null) => ({ userEmail: async () => email });

  it("accepts a live session of ADMIN_EMAIL (any letter case)", async () => {
    expect(await hasAdminAccess(adminToken(), { auth: supabase("ARTIST@example.test"), adminEmail: ADMIN, nowSeconds: NOW })).toBe(true);
  });
  it("refuses a valid session for another email", async () => {
    expect(await hasAdminAccess(adminToken(), { auth: supabase("someone@example.test"), adminEmail: ADMIN, nowSeconds: NOW })).toBe(false);
  });
  it("refuses a token Supabase does not accept, no token, and an unset ADMIN_EMAIL", async () => {
    expect(await hasAdminAccess(adminToken(), { auth: supabase(null), adminEmail: ADMIN, nowSeconds: NOW })).toBe(false);
    expect(await hasAdminAccess(undefined, { auth: supabase(ADMIN), adminEmail: ADMIN, nowSeconds: NOW })).toBe(false);
    expect(await hasAdminAccess(adminToken(), { auth: supabase(ADMIN), adminEmail: "", nowSeconds: NOW })).toBe(false);
  });
  it("ends sessions 7 days after sign-in, however often they were refreshed", async () => {
    const auth = supabase(ADMIN);
    const almost = adminToken(NOW - SESSION_MAX_AGE_SECONDS + 60);
    const over = adminToken(NOW - SESSION_MAX_AGE_SECONDS - 1);
    expect(await hasAdminAccess(almost, { auth, adminEmail: ADMIN, nowSeconds: NOW })).toBe(true);
    expect(await hasAdminAccess(over, { auth, adminEmail: ADMIN, nowSeconds: NOW })).toBe(false);
    expect(signedInAt(almost)).toBe(NOW - SESSION_MAX_AGE_SECONDS + 60);
  });
  it("session cookies are httpOnly, SameSite=Lax and expire with the 7 days", () => {
    const cookies = sessionCookies({ accessToken: adminToken(NOW - 86_400), refreshToken: "r" }, true, NOW);
    expect(cookies.map((c) => c.name)).toEqual([ACCESS_COOKIE, REFRESH_COOKIE]);
    for (const c of cookies) {
      expect(c.options).toEqual({ httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: SESSION_MAX_AGE_SECONDS - 86_400 });
    }
  });
});

describe("session refresh in the proxy", () => {
  const auth = (result: () => Promise<{ accessToken: string; refreshToken: string; email: string }>) => {
    const loggedOut: string[] = [];
    return { loggedOut, auth: { refresh: result, logout: async (t: string) => void loggedOut.push(t) } };
  };

  it("does nothing while the access token has more than a minute left", async () => {
    const { auth: a } = auth(async () => {
      throw new Error("must not refresh");
    });
    expect(await refreshSession({ access: adminToken(), refresh: "r" }, { auth: a, nowSeconds: NOW })).toEqual({ action: "none" });
    expect(await refreshSession({ access: adminToken() }, { auth: a, nowSeconds: NOW })).toEqual({ action: "none" });
  });
  it("refreshes an expiring token", async () => {
    const fresh = { accessToken: adminToken(NOW - 7200, NOW + 3600), refreshToken: "r2", email: ADMIN };
    const { auth: a } = auth(async () => fresh);
    expect(await refreshSession({ access: adminToken(NOW - 7200, NOW + 30), refresh: "r1" }, { auth: a, nowSeconds: NOW })).toEqual({
      action: "set",
      session: fresh,
    });
  });
  it("signs out when Supabase refuses the refresh token or the 7 days are over; keeps cookies on a network error", async () => {
    const refused = auth(async () => {
      throw new AuthApiError(400, "refresh_token_not_found");
    });
    expect(await refreshSession({ refresh: "r" }, { auth: refused.auth, nowSeconds: NOW })).toEqual({ action: "clear" });

    const old = { accessToken: adminToken(NOW - SESSION_MAX_AGE_SECONDS - 10), refreshToken: "r2", email: ADMIN };
    const tooOld = auth(async () => old);
    expect(await refreshSession({ refresh: "r" }, { auth: tooOld.auth, nowSeconds: NOW })).toEqual({ action: "clear" });
    expect(tooOld.loggedOut).toEqual([old.accessToken]);

    const offline = auth(async () => {
      throw new AuthApiError(0, "network_error");
    });
    expect(await refreshSession({ refresh: "r" }, { auth: offline.auth, nowSeconds: NOW })).toEqual({ action: "none" });
  });
});

describe("Supabase Auth requests", () => {
  function fakeFetch(reply: (url: string, init: RequestInit) => { status: number; body: unknown }) {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const r = reply(url, init);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch;
    return { calls, impl };
  }

  it("asks for a magic link without ever creating a user, with the PKCE challenge and the callback", async () => {
    const f = fakeFetch(() => ({ status: 200, body: {} }));
    const api = createAuthApi({ url: "https://proj.supabase.co/", apiKey: "sb_publishable_x", fetch: f.impl });
    await api.sendMagicLink(ADMIN, "challenge123", "https://site.test/admin/auth/callback");
    expect(f.calls[0].url).toBe(`https://proj.supabase.co/auth/v1/otp?redirect_to=${encodeURIComponent("https://site.test/admin/auth/callback")}`);
    expect(JSON.parse(String(f.calls[0].init.body))).toMatchObject({
      email: ADMIN,
      create_user: false,
      code_challenge: "challenge123",
      code_challenge_method: "s256",
    });
    expect((f.calls[0].init.headers as Record<string, string>).apikey).toBe("sb_publishable_x");
  });

  it("turns Supabase errors into AuthApiError with its error code", async () => {
    const f = fakeFetch(() => ({ status: 429, body: { code: 429, error_code: "over_email_send_rate_limit", msg: "..." } }));
    const api = createAuthApi({ url: "https://proj.supabase.co", apiKey: "k", fetch: f.impl });
    await expect(api.sendMagicLink(ADMIN, "c", "https://x")).rejects.toMatchObject({ status: 429, code: "over_email_send_rate_limit" });
  });

  it("exchanges the link's code with the verifier, and reads the session", async () => {
    const f = fakeFetch(() => ({ status: 200, body: { access_token: "a", refresh_token: "r", user: { email: ADMIN } } }));
    const api = createAuthApi({ url: "https://proj.supabase.co", apiKey: "k", fetch: f.impl });
    expect(await api.exchangeCode("code1", "verifier1")).toEqual({ accessToken: "a", refreshToken: "r", email: ADMIN });
    expect(f.calls[0].url).toBe("https://proj.supabase.co/auth/v1/token?grant_type=pkce");
    expect(JSON.parse(String(f.calls[0].init.body))).toEqual({ auth_code: "code1", code_verifier: "verifier1" });
  });

  it("userEmail is null for any token Supabase refuses", async () => {
    const f = fakeFetch((_url, init) =>
      (init.headers as Record<string, string>).Authorization === "Bearer good"
        ? { status: 200, body: { email: ADMIN } }
        : { status: 401, body: { error_code: "bad_jwt" } },
    );
    const api = createAuthApi({ url: "https://proj.supabase.co", apiKey: "k", fetch: f.impl });
    expect(await api.userEmail("good")).toBe(ADMIN);
    expect(await api.userEmail("forged")).toBeNull();
  });
});
