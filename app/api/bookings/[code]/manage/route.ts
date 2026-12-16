// GET /api/bookings/[code]/manage?token= (plan section 24): the booking and
// what the client may do with it, for a live change link. 401 otherwise.
import type { NextRequest } from "next/server";
import { handleClientView } from "@/lib/client-changes-api";
import { clientChangeService } from "@/lib/client-changes-data";

export async function GET(request: NextRequest, { params }: RouteContext<"/api/bookings/[code]/manage">) {
  const { status, body } = await handleClientView(
    { code: (await params).code, token: request.nextUrl.searchParams.get("token") },
    { getService: clientChangeService },
  );
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
