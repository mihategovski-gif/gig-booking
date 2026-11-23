// POST /api/admin/reviews/[id]/hide (plan section 8.2). Takes the review off the site (or keeps it off). Admin session required.
import { reviewActionRoute } from "@/lib/admin-routes";

export const POST = reviewActionRoute("hide");
