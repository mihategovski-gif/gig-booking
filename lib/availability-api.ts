// GET /api/availability (plan section 8.1): input validation and response
// shaping, separate from the Next.js route so it can be tested directly.

import { z } from "zod";
import { AvailabilityInputError, type AvailabilityService } from "./availability-service";
import { CalendarError } from "./calendar";
import { parseIsoDate } from "./time";

const actsParam = z
  .string()
  .trim()
  .min(1, "At least one act is required")
  .transform((s) => s.split(",").map((a) => a.trim()).filter(Boolean))
  .pipe(
    z
      .array(z.string().regex(/^[a-z][a-z0-9_]*$/, "Invalid act id"))
      .min(1, "At least one act is required")
      .max(10)
      .refine((acts) => new Set(acts).size === acts.length, "Each act may appear only once"),
  );

const hoursParam = z
  .string()
  .trim()
  .regex(/^\d{1,2}(\.\d{1,2})?$/, "Length must be a number of hours, for example 4 or 4.5")
  .transform(Number)
  .pipe(z.number().positive("Length must be more than 0"));

export const availabilityQuerySchema = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must be YYYY-MM").optional(),
    date: z
      .string()
      .refine((d) => parseIsoDate(d) !== null, "Date must be a real date as YYYY-MM-DD")
      .optional(),
    hours: hoursParam,
    acts: actsParam,
  })
  .superRefine((q, ctx) => {
    if ((q.month === undefined) === (q.date === undefined)) {
      ctx.addIssue({ code: "custom", path: ["month"], message: "Give exactly one of month or date" });
    }
  });

export interface ApiResult {
  status: number;
  body: unknown;
}

const REQUIRED_KEYS = ["hours", "acts"] as const;

/** Handles one availability request. Never returns busy times or calendar details. */
export async function handleAvailabilityRequest(
  params: URLSearchParams,
  getService: () => AvailabilityService,
  log: (message: string) => void = (m) => console.error(m),
): Promise<ApiResult> {
  const raw: Record<string, string> = {};
  for (const key of ["month", "date", ...REQUIRED_KEYS]) {
    const value = params.get(key);
    if (value !== null) raw[key] = value;
  }

  const parsed = availabilityQuerySchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(parsed.error).fieldErrors } };
  }
  const q = parsed.data;

  try {
    const service = getService();
    const body = q.month
      ? await service.monthAvailability({ month: q.month, hours: q.hours, acts: q.acts })
      : await service.dateSlots({ date: q.date!, hours: q.hours, acts: q.acts });
    return { status: 200, body };
  } catch (error) {
    if (error instanceof AvailabilityInputError) {
      return { status: 400, body: { error: "invalid_request", fieldErrors: error.fieldErrors } };
    }
    // Calendar or database unreadable: never fall back to "everything free" (section 7.4).
    if (error instanceof CalendarError) {
      log(`availability: calendar unavailable (${error.kind})${error.calendarId ? ` for ${error.calendarId}` : ""}`);
    } else {
      log(`availability: data unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    }
    return { status: 503, body: { error: "availability_unavailable" } };
  }
}
