import createMiddleware from "next-intl/middleware";
import { NextResponse, type NextRequest } from "next/server";
import { routing } from "./i18n/routing";
import {
  ACCESS_COOKIE,
  authApiFromEnv,
  clearedSessionCookies,
  REFRESH_COOKIE,
  refreshSession,
  secureCookies,
  sessionCookies,
  type CookieToSet,
} from "./lib/admin-auth";
import { unknownActPath } from "./lib/seo";

const intl = createMiddleware(routing);

function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/") || pathname.startsWith("/api/admin/");
}

/**
 * Admin requests: keep the Supabase session fresh (its access token lasts one
 * hour) and end it after 7 days. This only maintains the cookies; every admin
 * page and route still checks the session itself (lib/admin-session.ts).
 */
async function adminProxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  let cookies: CookieToSet[] = [];

  if (!pathname.startsWith("/admin/auth/") && pathname !== "/api/admin/login") {
    try {
      const now = Date.now() / 1000;
      const outcome = await refreshSession(
        { access: request.cookies.get(ACCESS_COOKIE)?.value, refresh: request.cookies.get(REFRESH_COOKIE)?.value },
        { auth: authApiFromEnv(), nowSeconds: now },
      );
      const secure = secureCookies(process.env.APP_URL);
      if (outcome.action === "set") cookies = sessionCookies(outcome.session, secure, now);
      if (outcome.action === "clear") cookies = clearedSessionCookies(secure);
    } catch {
      // Not configured or unreachable: leave the cookies; the session check refuses the request.
    }
  }

  // The page or route handling this request sees the new cookies too.
  for (const c of cookies) {
    if (c.options.maxAge > 0) request.cookies.set(c.name, c.value);
    else request.cookies.delete(c.name);
  }
  const response = NextResponse.next({ request });
  for (const c of cookies) response.cookies.set(c.name, c.value, c.options);
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

export default async function proxy(request: NextRequest) {
  if (isAdminPath(request.nextUrl.pathname)) return adminProxy(request);
  // An act with no page (plan section 22): a real 404 on the first request too.
  const notFoundPath = unknownActPath(request.nextUrl.pathname);
  if (notFoundPath) return NextResponse.rewrite(new URL(notFoundPath, request.url));
  return intl(request);
}

export const config = {
  // Public pages (API routes, Next.js internals and files with an extension,
  // such as favicon.ico or sitemap.xml, are skipped), plus the admin area.
  matcher: ["/((?!api|admin|_next|_vercel|.*\\..*).*)", "/admin/:path*", "/api/admin/:path*"],
};
