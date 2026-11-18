// The admin session check on the server, for every /admin page and every
// /api/admin route (plan section 8.2). It asks Supabase about the session's
// access token on each request and compares its email with ADMIN_EMAIL.
import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { NextRequest } from "next/server";
import { ACCESS_COOKIE, authApiFromEnv, hasAdminAccess, type AuthApi } from "./admin-auth";

let auth: AuthApi | null = null;

export function authApi(): AuthApi {
  auth ??= authApiFromEnv();
  return auth;
}

export function adminEmailFromEnv(): string | null {
  return process.env.ADMIN_EMAIL?.trim() || null;
}

function checkToken(token: string | undefined): Promise<boolean> {
  return hasAdminAccess(token, { auth: authApi(), adminEmail: adminEmailFromEnv() });
}

/** For server components: whether this request carries the admin's session. Once per request (React cache). */
export const isAdminSession = cache(async (): Promise<boolean> => {
  const jar = await cookies();
  return checkToken(jar.get(ACCESS_COOKIE)?.value);
});

/** For admin pages: sends everyone else to the login page. */
export async function requireAdminPage(): Promise<void> {
  if (!(await isAdminSession())) redirect("/admin/login");
}

const NO_STORE = { "Cache-Control": "no-store" };

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/**
 * Wraps an /api/admin route handler: 401 without the admin's session, before
 * the handler runs. Requests that change something must also come from this
 * site (Origin header), on top of the SameSite=Lax session cookies.
 */
export function adminRoute<Ctx>(handler: (request: NextRequest, ctx: Ctx) => Promise<Response>) {
  return async (request: NextRequest, ctx: Ctx): Promise<Response> => {
    if (!(await checkToken(request.cookies.get(ACCESS_COOKIE)?.value))) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      const origin = request.headers.get("origin");
      if (origin && origin !== request.nextUrl.origin) return jsonResponse({ error: "forbidden" }, 403);
    }
    return handler(request, ctx);
  };
}

/** Reads a JSON body; null when it is missing or not JSON. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
