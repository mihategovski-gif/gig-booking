// POST /api/admin/reviews/[id]/approve (plan section 8.2). Shows the review publicly. Admin session required.
import { reviewActionRoute } from "@/lib/admin-routes";

export const POST = reviewActionRoute("approve");
