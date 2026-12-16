// Enquiry API handlers (plan sections 8.1, 8.2 and 23) without Next.js:
// honeypot, rate limit, input checks (Zod), calls into the enquiry service,
// response shaping. The routes in app/api wrap these.

import { z } from "zod";
import type { ApiResult } from "./availability-api";
import type { Enquiry, EnquiryService } from "./enquiries";
import { enquiryRequestSchema } from "./enquiry-request";
import type { RateLimiter } from "./rate-limit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/enquiries. Same honeypot and rate limit as bookings (section 14).
 * 201 { ok: true }; 400 with field errors; 429 at the rate limit. Never
 * creates a booking or a calendar event (section 23).
 */
export async function handleCreateEnquiry(
  input: { body: unknown; ip: string },
  deps: { getService: () => Pick<EnquiryService, "create">; limiter: RateLimiter },
): Promise<ApiResult> {
  const body = input.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: {} } };
  }
  const raw = body as Record<string, unknown>;

  // 1. Honeypot: a fake success, so bots learn nothing. Nothing is stored or sent.
  if (typeof raw.website === "string" && raw.website.trim() !== "") return { status: 201, body: { ok: true } };

  // 2. Rate limit per IP.
  if (!(await deps.limiter.hit(input.ip))) return { status: 429, body: { error: "rate_limited" } };

  const parsed = enquiryRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(parsed.error).fieldErrors } };
  }

  const result = await deps.getService().create(parsed.data);
  if (!result.ok) return { status: 400, body: { error: "invalid_request", fieldErrors: result.fieldErrors } };
  return { status: 201, body: { ok: true } };
}

/** An enquiry as admin receives it. Admin is signed in, so contact details are included. */
export function enquiryJson(e: Enquiry) {
  return {
    id: e.id,
    status: e.status,
    desiredDate: e.desiredDate,
    preferredStart: e.preferredStart,
    hours: e.hours,
    acts: e.actIds,
    clientName: e.clientName,
    email: e.email,
    phone: e.phone,
    message: e.message,
    locale: e.locale,
    bookingId: e.bookingId,
    bookingCode: e.bookingCode,
    createdAt: e.createdAt.toUTC().toISO({ suppressMilliseconds: true }),
  };
}

export type EnquiryJson = ReturnType<typeof enquiryJson>;

/** GET /api/admin/enquiries: newest first. */
export async function handleListEnquiries(service: Pick<EnquiryService, "list">): Promise<ApiResult> {
  return { status: 200, body: { enquiries: (await service.list()).map(enquiryJson) } };
}

export const enquiryStatusSchema = z.object({ status: z.enum(["answered", "closed"]) });

/** POST /api/admin/enquiries/[id]/status with { status: "answered" | "closed" }. */
export async function handleEnquiryStatus(id: string, body: unknown, service: Pick<EnquiryService, "setStatus">): Promise<ApiResult> {
  if (!UUID.test(id)) return { status: 404, body: { error: "not_found" } };
  const parsed = enquiryStatusSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(parsed.error).fieldErrors } };
  }
  const result = await service.setStatus(id, parsed.data.status);
  if (!result.ok) return { status: 404, body: { error: "not_found" } };
  return { status: 200, body: { enquiry: enquiryJson(result.enquiry) } };
}
