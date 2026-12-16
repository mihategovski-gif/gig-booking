// POST /api/bookings/[code]/cancel { token, reason? } (plan section 24): the
// client cancels an accepted gig before the deadline, or withdraws a pending
// request. 200 with the new state; 401 invalid_link; 409 too_late or
// not_changeable; 429 when limited.
import type { NextRequest } from "next/server";
import { handleClientAction } from "@/lib/client-changes-api";
import { clientChangeService } from "@/lib/client-changes-data";
import { clientActionLimiter } from "@/lib/client-changes-limiter";
import { clientIp } from "@/lib/rate-limit";

export async function POST(request: NextRequest, { params }: RouteContext<"/api/bookings/[code]/cancel">) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const { status, body: out } = await handleClientAction(
    "cancel",
    { code: (await params).code, body, ip: clientIp(request.headers) },
    { getService: clientChangeService, limiter: clientActionLimiter },
  );
  return Response.json(out, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
