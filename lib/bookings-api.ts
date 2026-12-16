// POST /api/bookings (plan section 8.1): honeypot, rate limit, validation and
// response shaping, separate from the Next.js route so it can be tested directly.

import { z } from "zod";
import { AvailabilityInputError } from "./availability-service";
import { bookingRequestSchema } from "./booking-request";
import { generateBookingCode, statusPath, type BookingService } from "./bookings";
import { CalendarError } from "./calendar";
import type { RateLimiter } from "./rate-limit";
import type { ApiResult } from "./availability-api";

export async function handleCreateBooking(
  input: { body: unknown; ip: string },
  deps: {
    getService: () => BookingService;
    limiter: RateLimiter;
    log?: (line: string) => void;
  },
): Promise<ApiResult> {
  const log = deps.log ?? ((line: string) => console.error(line));
  const body = input.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: {} } };
  }
  const raw = body as Record<string, unknown>;

  // 1. Honeypot: a fake success, so bots learn nothing. Nothing is stored or sent.
  if (typeof raw.website === "string" && raw.website.trim() !== "") {
    const code = generateBookingCode();
    return { status: 201, body: { code, statusUrl: statusPath(raw.locale === "en" ? "en" : "mk", code) } };
  }

  // 2. Rate limit per IP.
  if (!(await deps.limiter.hit(input.ip))) {
    return { status: 429, body: { error: "rate_limited" } };
  }

  const parsed = bookingRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(parsed.error).fieldErrors } };
  }

  try {
    const result = await deps.getService().createRequest(parsed.data);
    if (result.kind === "slot_taken") return { status: 409, body: { error: "slot_taken" } };
    return { status: 201, body: { code: result.code, statusUrl: result.statusUrl } };
  } catch (error) {
    if (error instanceof AvailabilityInputError) {
      return { status: 400, body: { error: "invalid_request", fieldErrors: error.fieldErrors } };
    }
    // Without a fresh calendar read the slot cannot be confirmed free (section 7.4).
    if (error instanceof CalendarError) {
      log(`bookings: calendar unavailable (${error.kind})`);
    } else {
      log(`bookings: request failed (${error instanceof Error ? error.name : "unknown error"})`);
    }
    return { status: 503, body: { error: "booking_unavailable" } };
  }
}
