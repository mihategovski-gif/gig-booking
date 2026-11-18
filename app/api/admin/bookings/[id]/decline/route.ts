// POST /api/admin/bookings/[id]/decline (plan section 8.2). Admin session required.
import { bookingActionRoute } from "@/lib/admin-routes";

export const POST = bookingActionRoute("decline");
