// Shared body of the four POST /api/admin/bookings/[id]/<action> routes.
import "server-only";
import type { NextRequest } from "next/server";
import { handleBookingAction, type BookingAction } from "./admin-api";
import { adminBookingService } from "./admin-data";
import { adminRoute, jsonResponse, readJson } from "./admin-session";

export function bookingActionRoute(action: BookingAction) {
  return adminRoute(async (request: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
    const { id } = await ctx.params;
    try {
      const { status, body } = await handleBookingAction(action, id, await readJson(request), adminBookingService());
      return jsonResponse(body, status);
    } catch (error) {
      console.error(`admin ${action}: failed (${error instanceof Error ? error.message : "unknown error"})`);
      return jsonResponse({ error: "server_error" }, 500);
    }
  });
}
