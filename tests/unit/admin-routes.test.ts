// Admin access test (plan section 16): every /api/admin route returns 401
// without a session and with a valid session for another email.
//
// Imports the real route modules found on disk, so a new route is covered
// automatically. Supabase Auth is faked at the network level; the data layer
// is replaced by modules that fail loudly, so a handler that ran despite a bad
// session would answer 500 instead of 401.
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ACCESS_COOKIE, REFRESH_COOKIE } from "@/lib/admin-auth";

const touched: string[] = [];
const explode = (name: string) =>
  new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") return undefined;
        touched.push(`${name}.${String(prop)}`);
        throw new Error(`${name}.${String(prop)} used without an admin session`);
      },
    },
  );
vi.mock("@/lib/admin-data", () => explode("admin-data"));
vi.mock("@/lib/reviews-data", () => explode("reviews-data"));
vi.mock("@/lib/enquiries-data", () => explode("enquiries-data"));
vi.mock("@/lib/gallery-data", () => explode("gallery-data"));
vi.mock("@/lib/availability-data", () => ({ ...explode("availability-data"), appUrl: () => "http://localhost:3000" }));

const ADMIN = "artist@example.test";
const NOW = Math.floor(Date.now() / 1000);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (email: string) => `${b64({ alg: "ES256" })}.${b64({ email, exp: NOW + 3600, amr: [{ method: "otp", timestamp: NOW - 60 }] })}.sig`;
const OTHER_TOKEN = jwt("someone@example.test");

const API_DIR = path.join(process.cwd(), "app", "api", "admin");
/** Public by design: the login form must work without a session (rules 3 to 5). */
const PUBLIC = new Set(["login/route.ts"]);

function routeFiles(dir: string, base = ""): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    return statSync(full).isDirectory() ? routeFiles(full, rel) : name === "route.ts" ? [rel] : [];
  });
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

beforeAll(() => {
  vi.stubEnv("ADMIN_EMAIL", ADMIN);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  // Supabase Auth: OTHER_TOKEN is a real, live session, but for another email.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const auth = (init.headers as Record<string, string>)?.Authorization;
    if (String(url).endsWith("/auth/v1/user") && auth === `Bearer ${OTHER_TOKEN}`) {
      return Response.json({ email: "someone@example.test" });
    }
    return Response.json({ error_code: "bad_jwt" }, { status: 401 });
  });
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const files = routeFiles(API_DIR).sort();

describe("every /api/admin route refuses anyone but the admin", () => {
  it("finds the admin routes of this milestone", () => {
    expect(files).toEqual(
      expect.arrayContaining([
        "bookings/route.ts",
        "bookings/[id]/accept/route.ts",
        "bookings/[id]/decline/route.ts",
        "bookings/[id]/cancel/route.ts",
        "bookings/[id]/change-time/route.ts",
        "blocks/route.ts",
        "blocks/[id]/route.ts",
        "enquiries/route.ts",
        "enquiries/[id]/status/route.ts",
        "gallery/route.ts",
        "gallery/[id]/route.ts",
        "gallery/upload/route.ts",
        "settings/route.ts",
        "logout/route.ts",
        "login/route.ts",
      ]),
    );
  });

  const cases = files.filter((f) => !PUBLIC.has(f));
  for (const file of cases) {
    it(`${file}: 401 without a session, with a forged token and with another email's session`, async () => {
      const mod = (await import(/* @vite-ignore */ path.join(API_DIR, file))) as Record<string, unknown>;
      const methods = METHODS.filter((m) => typeof mod[m] === "function");
      expect(methods.length).toBeGreaterThan(0);
      const url = `http://localhost:3000/api/admin/${file.replace(/\/?route\.ts$/, "").replace("[id]", "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b")}`;

      for (const method of methods) {
        const sessions: Record<string, string | null> = { none: null, forged: jwt(ADMIN), other: OTHER_TOKEN };
        for (const [label, token] of Object.entries(sessions)) {
          const headers = new Headers({ "Content-Type": "application/json", Origin: "http://localhost:3000" });
          if (token) headers.set("Cookie", `${ACCESS_COOKIE}=${token}; ${REFRESH_COOKIE}=r`);
          const body = method === "GET" ? undefined : JSON.stringify({ force: true, message: "x", start: "2030-01-01T20:00:00Z", hours: 2 });
          const request = new NextRequest(url, { method, headers, body });
          const ctx = { params: Promise.resolve({ id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b" }) };
          const response = (await (mod[method] as (r: NextRequest, c: unknown) => Promise<Response>)(request, ctx)) as Response;
          expect(response.status, `${method} ${file} (${label})`).toBe(401);
          expect(await response.json()).toEqual({ error: "unauthorized" });
        }
      }
      expect(touched, "no data was read or changed").toEqual([]);
    });
  }
});
