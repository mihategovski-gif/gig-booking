// GET /api/admin/bookings?status=pending,accepted and POST /api/admin/bookings
// (Add gig, plan sections 8.2 and 19). Admin session required.
import { handleCreateManualGig, handleListBookings } from "@/lib/admin-api";
import { adminBookingService } from "@/lib/admin-data";
import { adminRoute, jsonResponse, readJson } from "@/lib/admin-session";

export const GET = adminRoute(async (request) => {
  try {
    const { status, body } = await handleListBookings(request.nextUrl.searchParams, adminBookingService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin bookings: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});

export const POST = adminRoute(async (request) => {
  try {
    const { status, body } = await handleCreateManualGig(await readJson(request), adminBookingService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin add gig: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
