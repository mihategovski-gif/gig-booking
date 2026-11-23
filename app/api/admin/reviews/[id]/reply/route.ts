// POST /api/admin/reviews/[id]/reply (plan section 8.2). Body { reply } sets the artist's public reply; null or empty removes it. Admin session required.
import { reviewActionRoute } from "@/lib/admin-routes";

export const POST = reviewActionRoute("reply");
