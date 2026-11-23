// Body of POST /api/enquiries (plan sections 8.1 and 23): the "ask anyway"
// form for a date that shows no free slot. Shared by the form (client-side
// checks) and the API route. No I/O.
//
// Rules that depend on stored settings (the date must be within the booking
// horizon, acts must be offered, the length must be an allowed one) are
// checked by the server (lib/enquiries.ts), not here.

import { z } from "zod";
import { BOOKING_LIMITS } from "./booking-request";

export const ENQUIRY_LIMITS = {
  clientName: BOOKING_LIMITS.clientName,
  email: BOOKING_LIMITS.email,
  phoneMin: BOOKING_LIMITS.phoneMin,
  phone: BOOKING_LIMITS.phone,
  message: 2000,
} as const;

const optionalText = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((s) => s || null)
    .refine((s) => s === null || s.length >= min, `At least ${min} characters`);

export const enquiryRequestSchema = z.object({
  /** YYYY-MM-DD in the artist's timezone. */
  desiredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be a date (YYYY-MM-DD)"),
  acts: z
    .array(z.string().regex(/^[a-z][a-z0-9_]*$/))
    .max(10)
    .refine((acts) => new Set(acts).size === acts.length, "Each act may appear only once")
    .nullish()
    .transform((a) => a ?? []),
  hours: z.number().positive().max(24).nullish().transform((h) => h ?? null),
  /** HH:MM, local time. */
  preferredStart: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be a time (HH:MM)")
    .nullish()
    .or(z.literal(""))
    .transform((s) => s || null),
  clientName: z.string().trim().min(1).max(ENQUIRY_LIMITS.clientName),
  // The database accepts anything shaped like a@b; the form asks for a real address.
  email: z.string().trim().max(ENQUIRY_LIMITS.email).pipe(z.email()),
  phone: optionalText(ENQUIRY_LIMITS.phone, ENQUIRY_LIMITS.phoneMin),
  message: optionalText(ENQUIRY_LIMITS.message),
  locale: z.enum(["mk", "en"]),
  consent: z.literal(true),
  // Honeypot: real visitors leave it empty. The server answers a filled one with a fake success.
  website: z.string().max(500).optional(),
});

export type EnquiryRequest = z.output<typeof enquiryRequestSchema>;

/** Fields of the enquiry form, in display order (for focusing the first invalid one). */
export const ENQUIRY_FIELDS = [
  "desiredDate",
  "acts",
  "hours",
  "preferredStart",
  "clientName",
  "email",
  "phone",
  "message",
  "consent",
] as const;

export type EnquiryField = (typeof ENQUIRY_FIELDS)[number];

/** Names of the enquiry fields that failed validation, in display order. */
export function invalidEnquiryFields(fieldErrors: Record<string, unknown>): EnquiryField[] {
  return ENQUIRY_FIELDS.filter((f) => {
    const errors = fieldErrors[f];
    return Array.isArray(errors) ? errors.length > 0 : Boolean(errors);
  });
}
