// GET /api/bookings/[code]: the public summary of one booking (plan section
// 8.1): status, acts, start, end, event type, venue name, the email used and
// the artist's message. 404 for unknown codes; 503 when the database cannot be
// read.
import { DateTime } from "luxon";
import { connection } from "next/server";
import { normaliseCode, publicBooking, publicBookingJson } from "@/lib/booking-status";
import { loadPublicBooking } from "@/lib/booking-status-data";

const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

export async function GET(_request: Request, { params }: RouteContext<"/api/bookings/[code]">) {
  await connection();
  const code = normaliseCode((await params).code);
  if (!code) return Response.json({ error: "not_found" }, { status: 404, headers });
  try {
    const row = await loadPublicBooking(code);
    if (!row) return Response.json({ error: "not_found" }, { status: 404, headers });
    return Response.json(publicBookingJson(publicBooking(row, DateTime.utc())), { headers });
  } catch (error) {
    console.error(`booking status: database unavailable (${error instanceof Error ? error.name : "unknown error"})`);
    return Response.json({ error: "unavailable" }, { status: 503, headers });
  }
}
