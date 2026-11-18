// POST /api/admin/bookings/[id]/accept (plan section 8.2). Admin session required.
import { bookingActionRoute } from "@/lib/admin-routes";

export const POST = bookingActionRoute("accept");
