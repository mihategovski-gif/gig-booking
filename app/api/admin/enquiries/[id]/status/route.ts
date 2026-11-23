// POST /api/admin/enquiries/[id]/status with { "status": "answered" | "closed" }
// (plan sections 8.2 and 23): Mark answered, Close. Admin session required.
import type { NextRequest } from "next/server";
import { handleEnquiryStatus } from "@/lib/enquiries-api";
import { enquiryService } from "@/lib/enquiries-data";
import { adminRoute, jsonResponse, readJson } from "@/lib/admin-session";

type Ctx = { params: Promise<{ id: string }> };

export const POST = adminRoute(async (request: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  try {
    const { status, body } = await handleEnquiryStatus(id, await readJson(request), enquiryService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin enquiry status: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
