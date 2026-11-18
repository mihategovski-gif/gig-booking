// GET /api/admin/bookings?status=pending,accepted (plan section 8.2). Admin session required.
import { handleListBookings } from "@/lib/admin-api";
import { adminBookingService } from "@/lib/admin-data";
import { adminRoute, jsonResponse } from "@/lib/admin-session";

export const GET = adminRoute(async (request) => {
  try {
    const { status, body } = await handleListBookings(request.nextUrl.searchParams, adminBookingService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin bookings: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
