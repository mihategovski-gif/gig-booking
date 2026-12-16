// GET, PUT /api/admin/settings: settings, bookable hours, acts, social links
// (plan sections 4 and 8.2). Admin session required.
import { handleGetSettings, handlePutSettings } from "@/lib/admin-api";
import { isAdminEmail } from "@/lib/admin-auth";
import { supabaseSettingsStore } from "@/lib/admin-data";
import { adminRoute, jsonResponse, readJson } from "@/lib/admin-session";
import { availabilityService } from "@/lib/availability-data";

/** Whether an address is one of the ADMIN_EMAIL addresses (the answer only, never the list). */
const isContactAdmin = (email: string) => isAdminEmail(email, process.env.ADMIN_EMAIL);

export const GET = adminRoute(async () => {
  try {
    const { status, body } = await handleGetSettings(supabaseSettingsStore, isContactAdmin);
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin settings: read failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});

export const PUT = adminRoute(async (request) => {
  try {
    const { status, body } = await handlePutSettings(await readJson(request), {
      store: supabaseSettingsStore,
      // New calendar IDs, buffers or hours apply to the next availability read.
      afterSave: () => availabilityService().clearCache(),
      isAdminEmail: isContactAdmin,
    });
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin settings: save failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
