// Body of POST /api/bookings (plan section 8.1). Shared by the booking form
// (client-side checks) and, from milestone 5, the API route. No I/O.
//
// Rules that depend on stored settings (which acts are active, allowed
// lengths, whether the start is free) are checked by the server, not here.

import { z } from "zod";

export const BOOKING_LIMITS = {
  clientName: 120,
  email: 254,
  phoneMin: 5,
  phone: 40,
  eventType: 80,
  venueName: 160,
  venueAddress: 300,
  notes: 2000,
  guestsMax: 100_000,
} as const;

const text = (max: number) => z.string().trim().min(1).max(max);

export const bookingRequestSchema = z.object({
  acts: z
    .array(z.string().regex(/^[a-z][a-z0-9_]*$/))
    .min(1)
    .max(10)
    .refine((acts) => new Set(acts).size === acts.length, "Each act may appear only once"),
  hours: z.number().positive().max(24),
  start: z.iso.datetime({ offset: false }),
  clientName: text(BOOKING_LIMITS.clientName),
  // The database accepts anything shaped like a@b; the form asks for a real address.
  email: z.string().trim().max(BOOKING_LIMITS.email).pipe(z.email()),
  phone: z.string().trim().min(BOOKING_LIMITS.phoneMin).max(BOOKING_LIMITS.phone),
  eventType: text(BOOKING_LIMITS.eventType),
  venueName: text(BOOKING_LIMITS.venueName),
  venueAddress: text(BOOKING_LIMITS.venueAddress),
  guests: z.number().int().positive().max(BOOKING_LIMITS.guestsMax).nullable().optional(),
  notes: z.string().trim().max(BOOKING_LIMITS.notes).optional(),
  locale: z.enum(["mk", "en"]),
  consent: z.literal(true),
  // Honeypot: real visitors leave it empty. The server answers a filled one with a fake success.
  website: z.string().max(500).optional(),
});

export type BookingRequest = z.infer<typeof bookingRequestSchema>;

/** Fields the client fills in on the details step, in display order. */
export const DETAIL_FIELDS = [
  "clientName",
  "email",
  "phone",
  "eventType",
  "venueName",
  "venueAddress",
  "guests",
  "notes",
  "consent",
] as const;

export type DetailField = (typeof DETAIL_FIELDS)[number];

/** Names of the detail fields that failed validation, in display order. */
export function invalidDetailFields(fieldErrors: Record<string, unknown>): DetailField[] {
  return DETAIL_FIELDS.filter((f) => {
    const errors = fieldErrors[f];
    return Array.isArray(errors) ? errors.length > 0 : Boolean(errors);
  });
}
