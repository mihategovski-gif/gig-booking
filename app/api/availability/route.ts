// GET /api/availability?month=YYYY-MM&hours=4&acts=dj,piano
// GET /api/availability?date=YYYY-MM-DD&hours=4&acts=dj,piano
// Returns free start times only (plan section 8.1). 400 on invalid input,
// 503 when the calendar cannot be read.
import type { NextRequest } from "next/server";
import { handleAvailabilityRequest } from "@/lib/availability-api";
import { availabilityService } from "@/lib/availability-data";

export async function GET(request: NextRequest) {
  const { status, body } = await handleAvailabilityRequest(request.nextUrl.searchParams, availabilityService);
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
