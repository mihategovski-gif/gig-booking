// GET /admin/auth/callback: where the sign-in link lands (plan section 8.2).
//
//   ?code=...                      Supabase's standard link (PKCE): traded for a
//                                  session with the verifier cookie set when
//                                  the link was requested, so it works in the
//                                  browser that asked for it.
//   ?token_hash=...&type=magiclink A link from a custom email template (works
//                                  in any browser; see README) or from the tests.
//
// Only a session for ADMIN_EMAIL is kept; any other is ended at once.
import { NextResponse, type NextRequest } from "next/server";
import {
  AuthApiError,
  isAdminEmail,
  PKCE_COOKIE,
  PKCE_COOKIE_PATH,
  secureCookies,
  sessionCookies,
  sessionSecondsLeft,
  type AuthSession,
} from "@/lib/admin-auth";
import { adminEmailFromEnv, authApi } from "@/lib/admin-session";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const secure = secureCookies(process.env.APP_URL);
  const to = (path: string) => {
    const response = NextResponse.redirect(new URL(path, request.nextUrl.origin), 303);
    response.headers.set("Cache-Control", "no-store");
    response.cookies.set(PKCE_COOKIE, "", { httpOnly: true, sameSite: "lax", secure, path: PKCE_COOKIE_PATH, maxAge: 0 });
    return response;
  };

  let session: AuthSession;
  try {
    const code = params.get("code");
    const tokenHash = params.get("token_hash");
    const type = params.get("type");
    if (code) {
      const verifier = request.cookies.get(PKCE_COOKIE)?.value;
      if (!verifier) return to("/admin/login?error=browser");
      session = await authApi().exchangeCode(code, verifier);
    } else if (tokenHash && (type === "magiclink" || type === "email")) {
      session = await authApi().verifyTokenHash(tokenHash, type);
    } else {
      return to("/admin/login?error=link");
    }
  } catch (error) {
    console.error(`admin sign-in: link refused (${error instanceof AuthApiError ? error.code || error.status : "unexpected error"})`);
    return to("/admin/login?error=link");
  }

  const now = Date.now() / 1000;
  if (!isAdminEmail(session.email, adminEmailFromEnv()) || sessionSecondsLeft(session.accessToken, now) <= 0) {
    await authApi().logout(session.accessToken);
    return to("/admin/login?error=link");
  }

  const response = to("/admin");
  for (const c of sessionCookies(session, secure, now)) response.cookies.set(c.name, c.value, c.options);
  return response;
}
