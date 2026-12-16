// GET /api/bookings/[code]/reschedule-availability?token=&month=YYYY-MM (or
// &date=YYYY-MM-DD) (plan section 24): free dates or start times to move the
// gig to, in the shapes of GET /api/availability. Free start times only.
import type { NextRequest } from "next/server";
import { handleRescheduleAvailability } from "@/lib/client-changes-api";
import { clientChangeService } from "@/lib/client-changes-data";

export async function GET(request: NextRequest, { params }: RouteContext<"/api/bookings/[code]/reschedule-availability">) {
  const { status, body } = await handleRescheduleAvailability(
    { code: (await params).code, params: request.nextUrl.searchParams },
    { getService: clientChangeService },
  );
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
