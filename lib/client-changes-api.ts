// The client's cancel and reschedule routes (plan section 24) without Next.js:
// input checks (Zod), rate limits, calls into the service, response shaping.
//
//   POST /api/bookings/[code]/manage-link            always 200 { ok: true }
//   GET  /api/bookings/[code]/manage?token=           the booking and what the client may do
//   GET  /api/bookings/[code]/reschedule-availability?token=&month= (or &date=)
//   POST /api/bookings/[code]/cancel      { token, reason? }
//   POST /api/bookings/[code]/reschedule  { token, start }
//
// Nothing changes on any error. Never returns busy times or calendar details.

import { z } from "zod";
import type { ApiResult } from "./availability-api";
import { normaliseCode, publicBookingJson } from "./booking-status";
import { CANCEL_REASON_MAX, CHANGE_TOKEN, type ClientChangeError, type ClientChangeService, type ClientView } from "./client-changes";
import type { RateLimiter } from "./rate-limit";
import { parseIsoDate } from "./time";

type Log = (line: string) => void;
const defaultLog: Log = (line) => console.error(line);

const token = z.string().regex(CHANGE_TOKEN, "Not a valid link");

/** The manage page's data as JSON. */
export function clientViewJson(v: ClientView) {
  return {
    booking: { ...publicBookingJson(v.booking), cancelledBy: v.booking.cancelledBy, withdrawn: v.booking.withdrawn === true },
    options: v.options,
    earliestDate: v.earliestDate,
    lastDate: v.lastDate,
    hours: v.hours,
    timezone: v.timezone,
  };
}

export type ClientViewJson = ReturnType<typeof clientViewJson>;

function errorResult(e: ClientChangeError): ApiResult {
  const body: Record<string, unknown> = { ...e };
  delete body.ok;
  delete body.status;
  return { status: e.status, body };
}

function respond(result: ClientView | ClientChangeError): ApiResult {
  return result.ok ? { status: 200, body: clientViewJson(result) } : errorResult(result);
}

const invalidLink: ApiResult = { status: 401, body: { error: "invalid_link" } };
const unavailable: ApiResult = { status: 503, body: { error: "unavailable" } };

function failure(what: string, error: unknown, log: Log): ApiResult {
  log(`client change: ${what} failed (${error instanceof Error ? error.name : "unknown error"})`);
  return unavailable;
}

/**
 * "Cancel or change" on the status page. The same answer whatever happens
 * (unknown code, nothing to change, limited), so it reveals nothing; only a
 * database failure answers 503, so the page can say to try again.
 */
export async function handleChangeLink(
  input: { code: string; ip: string },
  deps: { getService: () => ClientChangeService; limiter: RateLimiter; log?: Log },
): Promise<ApiResult> {
  const ok: ApiResult = { status: 200, body: { ok: true } };
  const code = normaliseCode(input.code);
  if (!code || !(await deps.limiter.hit(input.ip))) return ok;
  try {
    await deps.getService().sendLink(code);
    return ok;
  } catch (error) {
    return failure("change link", error, deps.log ?? defaultLog);
  }
}

export async function handleClientView(
  input: { code: string; token: string | null },
  deps: { getService: () => ClientChangeService; log?: Log },
): Promise<ApiResult> {
  const code = normaliseCode(input.code);
  const t = token.safeParse(input.token ?? "");
  if (!code || !t.success) return invalidLink;
  try {
    return respond(await deps.getService().view(code, t.data));
  } catch (error) {
    return failure("view", error, deps.log ?? defaultLog);
  }
}

const availabilitySchema = z
  .object({
    token,
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must be YYYY-MM").optional(),
    date: z
      .string()
      .refine((d) => parseIsoDate(d) !== null, "Date must be a real date as YYYY-MM-DD")
      .optional(),
  })
  .superRefine((q, ctx) => {
    if ((q.month === undefined) === (q.date === undefined)) {
      ctx.addIssue({ code: "custom", path: ["month"], message: "Give exactly one of month or date" });
    }
  });

export async function handleRescheduleAvailability(
  input: { code: string; params: URLSearchParams },
  deps: { getService: () => ClientChangeService; log?: Log },
): Promise<ApiResult> {
  const code = normaliseCode(input.code);
  if (!code) return invalidLink;
  const raw: Record<string, string> = {};
  for (const key of ["token", "month", "date"]) {
    const value = input.params.get(key);
    if (value !== null) raw[key] = value;
  }
  if (!token.safeParse(raw.token ?? "").success) return invalidLink;
  const parsed = availabilitySchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(parsed.error).fieldErrors } };
  }
  const q = parsed.data;
  try {
    const result = await deps.getService().availability(code, q.token, q.month ? { month: q.month } : { date: q.date! });
    return result.ok ? { status: 200, body: result.body } : errorResult(result);
  } catch (error) {
    return failure("availability", error, deps.log ?? defaultLog);
  }
}

export const clientCancelSchema = z.object({
  token,
  reason: z.string().max(CANCEL_REASON_MAX, `At most ${CANCEL_REASON_MAX} characters`).nullish(),
});

export const clientRescheduleSchema = z.object({
  token,
  start: z.iso.datetime({ offset: true, message: "Must be an ISO 8601 date and time" }),
});

export async function handleClientAction(
  action: "cancel" | "reschedule",
  input: { code: string; body: unknown; ip: string },
  deps: { getService: () => ClientChangeService; limiter: RateLimiter; log?: Log },
): Promise<ApiResult> {
  const code = normaliseCode(input.code);
  if (!code) return invalidLink;
  if (!(await deps.limiter.hit(input.ip))) return { status: 429, body: { error: "rate_limited" } };

  const body = typeof input.body === "object" && input.body !== null && !Array.isArray(input.body) ? input.body : {};
  if (!token.safeParse((body as Record<string, unknown>).token ?? "").success) return invalidLink;
  try {
    if (action === "cancel") {
      const p = clientCancelSchema.safeParse(body);
      if (!p.success) return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(p.error).fieldErrors } };
      return respond(await deps.getService().cancel(code, p.data.token, p.data.reason));
    }
    const p = clientRescheduleSchema.safeParse(body);
    if (!p.success) return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(p.error).fieldErrors } };
    return respond(await deps.getService().reschedule(code, p.data.token, p.data.start));
  } catch (error) {
    return failure(action, error, deps.log ?? defaultLog);
  }
}
