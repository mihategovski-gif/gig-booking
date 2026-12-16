// POST /api/admin/login { "email" } (plan section 8.2). Public: the same
// answer for every address; a sign-in link is requested from Supabase only
// for ADMIN_EMAIL, after the response is sent.
import { after, NextResponse, type NextRequest } from "next/server";
import { PKCE_COOKIE, secureCookies } from "@/lib/admin-auth";
import { handleAdminLogin, LINK_RATE_LIMIT, LOGIN_RATE_LIMIT } from "@/lib/admin-login";
import { appUrl } from "@/lib/availability-data";
import { adminEmailFromEnv, authApi, readJson } from "@/lib/admin-session";
import { clientIp } from "@/lib/rate-limit";
import { sharedRateLimiter } from "@/lib/rate-limit-data";

const ipLimiter = sharedRateLimiter("admin_login", LOGIN_RATE_LIMIT);
const linkLimiter = sharedRateLimiter("admin_link", LINK_RATE_LIMIT);

export async function POST(request: NextRequest) {
  const result = handleAdminLogin(
    { body: await readJson(request), ip: clientIp(request.headers), existingVerifier: request.cookies.get(PKCE_COOKIE)?.value },
    {
      adminEmail: adminEmailFromEnv(),
      auth: authApi(),
      redirectTo: `${appUrl()}/admin/auth/callback`,
      secure: secureCookies(process.env.APP_URL),
      ipLimiter,
      linkLimiter,
      defer: (work) => after(work),
    },
  );
  const response = NextResponse.json(result.body, { status: result.status, headers: { "Cache-Control": "no-store" } });
  for (const c of result.cookies) response.cookies.set(c.name, c.value, c.options);
  return response;
}
