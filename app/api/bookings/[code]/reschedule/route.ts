// POST /api/bookings/[code]/reschedule { token, start } (plan section 24): the
// client moves an accepted gig to a free time. 200 with the new state; 400
// for a start that is too soon; 401 invalid_link; 409 too_late, slot_taken or
// not_changeable; 429 when limited; 503 when the calendar cannot be read.
import type { NextRequest } from "next/server";
import { handleClientAction } from "@/lib/client-changes-api";
import { clientChangeService } from "@/lib/client-changes-data";
import { clientActionLimiter } from "@/lib/client-changes-limiter";
import { clientIp } from "@/lib/rate-limit";

export async function POST(request: NextRequest, { params }: RouteContext<"/api/bookings/[code]/reschedule">) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const { status, body: out } = await handleClientAction(
    "reschedule",
    { code: (await params).code, body, ip: clientIp(request.headers) },
    { getService: clientChangeService, limiter: clientActionLimiter },
  );
  return Response.json(out, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
