// POST /api/bookings: a booking request from the website (plan section 8.1).
// 201 { code, statusUrl }; 400 with field errors; 409 slot_taken; 429 when the
// rate limit is reached; 503 when availability cannot be confirmed.
import type { NextRequest } from "next/server";
import { handleCreateBooking } from "@/lib/bookings-api";
import { bookingService } from "@/lib/bookings-data";
import { BOOKING_RATE_LIMIT, clientIp } from "@/lib/rate-limit";
import { sharedRateLimiter } from "@/lib/rate-limit-data";

const limiter = sharedRateLimiter("booking", BOOKING_RATE_LIMIT);

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const { status, body: out } = await handleCreateBooking(
    { body, ip: clientIp(request.headers) },
    { getService: bookingService, limiter },
  );
  return Response.json(out, { status, headers: { "Cache-Control": "no-store" } });
}
