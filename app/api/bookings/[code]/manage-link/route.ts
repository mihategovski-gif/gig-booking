// POST /api/bookings/[code]/manage-link (plan section 24): emails a one-time
// change link to the booking's address. Always 200 { ok: true }, whatever the
// code, so it reveals nothing; 503 only when the database cannot be read.
import type { NextRequest } from "next/server";
import { handleChangeLink } from "@/lib/client-changes-api";
import { clientChangeService } from "@/lib/client-changes-data";
import { CHANGE_LINK_RATE_LIMIT, clientIp } from "@/lib/rate-limit";
import { sharedRateLimiter } from "@/lib/rate-limit-data";

const limiter = sharedRateLimiter("change_link", CHANGE_LINK_RATE_LIMIT);

export async function POST(request: NextRequest, { params }: RouteContext<"/api/bookings/[code]/manage-link">) {
  const { status, body } = await handleChangeLink(
    { code: (await params).code, ip: clientIp(request.headers) },
    { getService: clientChangeService, limiter },
  );
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
