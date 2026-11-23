// GET /api/admin/enquiries: every enquiry, newest first (plan sections 8.2
// and 23). Admin session required.
import { handleListEnquiries } from "@/lib/enquiries-api";
import { enquiryService } from "@/lib/enquiries-data";
import { adminRoute, jsonResponse } from "@/lib/admin-session";

export const GET = adminRoute(async () => {
  try {
    const { status, body } = await handleListEnquiries(enquiryService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin enquiries: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
