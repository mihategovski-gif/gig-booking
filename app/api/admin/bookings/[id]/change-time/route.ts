// POST /api/admin/bookings/[id]/change-time (plan section 8.2). Admin session required.
import { bookingActionRoute } from "@/lib/admin-routes";

export const POST = bookingActionRoute("change-time");
