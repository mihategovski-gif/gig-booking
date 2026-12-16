// POST /api/enquiries: "ask anyway" for a date with no free slot (plan
// sections 8.1 and 23). 201 { ok: true }; 400 with field errors; 429 when the
// rate limit is reached; 503 when the enquiry cannot be stored. Never creates a
// booking or a calendar event.
import type { NextRequest } from "next/server";
import { handleCreateEnquiry } from "@/lib/enquiries-api";
import { enquiryService } from "@/lib/enquiries-data";
import { clientIp, ENQUIRY_RATE_LIMIT } from "@/lib/rate-limit";
import { sharedRateLimiter } from "@/lib/rate-limit-data";

const limiter = sharedRateLimiter("enquiry", ENQUIRY_RATE_LIMIT);

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  try {
    const { status, body: out } = await handleCreateEnquiry({ body, ip: clientIp(request.headers) }, { getService: enquiryService, limiter });
    return Response.json(out, { status, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(`enquiries: request failed (${error instanceof Error ? error.name : "unknown error"})`);
    return Response.json({ error: "enquiry_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
