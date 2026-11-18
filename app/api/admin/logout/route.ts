// POST /api/admin/logout: signs the admin out (plan section 8.2, rule 8).
// Ends the session at Supabase and clears the session cookies.
import { NextResponse } from "next/server";
import { ACCESS_COOKIE, clearedSessionCookies, secureCookies } from "@/lib/admin-auth";
import { adminRoute, authApi } from "@/lib/admin-session";

export const POST = adminRoute(async (request) => {
  const token = request.cookies.get(ACCESS_COOKIE)?.value;
  if (token) await authApi().logout(token);
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  for (const c of clearedSessionCookies(secureCookies(process.env.APP_URL))) response.cookies.set(c.name, c.value, c.options);
  return response;
});
