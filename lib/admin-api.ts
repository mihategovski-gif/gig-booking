// The /api/admin/* handlers (plan section 8.2) without Next.js: input checks
// (Zod), calls into the services, response shaping. The routes wrap these in
// the admin session check (lib/admin-session.ts).

import { z } from "zod";
import type { BookingStatus } from "./availability";
import type { ApiResult } from "./availability-api";
import type { AdminActionResult, AdminBooking, AdminBookingService } from "./admin-bookings";
import { adminSettingsSchema, toSettingsForm, type SettingsStore } from "./admin-settings";

const STATUSES = ["pending", "accepted", "declined", "cancelled", "expired"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (dt: { toUTC(): { toISO(o: { suppressMilliseconds: boolean }): string | null } } | null) =>
  dt ? dt.toUTC().toISO({ suppressMilliseconds: true }) : null;

/** A booking as admin receives it. Admin is signed in, so client details are included. */
export function adminBookingJson(b: AdminBooking) {
  return {
    id: b.id,
    code: b.code,
    status: b.status,
    source: b.source,
    start: iso(b.start),
    end: iso(b.end),
    expiresAt: iso(b.expiresAt),
    createdAt: iso(b.createdAt),
    decidedAt: iso(b.decidedAt),
    acts: b.actIds,
    eventType: b.eventType,
    venueName: b.venueName,
    venueAddress: b.venueAddress,
    clientName: b.clientName,
    email: b.email,
    phone: b.phone,
    guests: b.guests,
    notes: b.notes,
    locale: b.locale,
    artistMessage: b.artistMessage,
    onCalendar: b.googleEventId != null,
    calendarSyncFailed: b.calendarSyncFailed,
    calendarMismatch: b.calendarMismatch
      ? {
          kind: b.calendarMismatch.kind,
          detectedAt: iso(b.calendarMismatch.detectedAt),
          eventStart: iso(b.calendarMismatch.eventStart),
          eventEnd: iso(b.calendarMismatch.eventEnd),
        }
      : null,
  };
}

export type AdminBookingJson = ReturnType<typeof adminBookingJson>;

function invalid(error: z.ZodError): ApiResult {
  return {
    status: 400,
    body: {
      error: "invalid_request",
      fieldErrors: z.flattenError(error).fieldErrors,
      // Nested forms (settings) need the full path of each problem, e.g. "bookableHours.2.opensAt".
      issues: error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
    },
  };
}

function actionResponse(result: AdminActionResult): ApiResult {
  if (result.ok) return { status: 200, body: { booking: adminBookingJson(result.booking) } };
  const body: Record<string, unknown> = { ...result };
  delete body.ok;
  delete body.status;
  return { status: result.status, body };
}

const message = z.string().max(1000, "At most 1,000 characters").nullish();

export const acceptSchema = z.object({ message, force: z.boolean().optional() });
export const decisionSchema = z.object({ message });
export const changeTimeSchema = z.object({
  start: z.iso.datetime({ offset: true, message: "Must be an ISO 8601 date and time" }),
  hours: z
    .number()
    .min(0.25, "At least 15 minutes")
    .max(24, "At most 24 hours")
    .refine((h) => Number.isInteger(Math.round(h * 600) / 10), "Whole minutes only"),
});

const statusQuery = z
  .string()
  .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(z.enum(STATUSES)).min(1));

export async function handleListBookings(params: URLSearchParams, service: Pick<AdminBookingService, "list">): Promise<ApiResult> {
  const raw = params.get("status");
  let statuses: BookingStatus[] | undefined;
  if (raw !== null) {
    const parsed = statusQuery.safeParse(raw);
    if (!parsed.success) return { status: 400, body: { error: "invalid_request", fieldErrors: { status: ["Unknown status"] } } };
    statuses = parsed.data;
  }
  const bookings = await service.list(statuses);
  return { status: 200, body: { bookings: bookings.map(adminBookingJson) } };
}

export type BookingAction = "accept" | "decline" | "cancel" | "change-time";

export async function handleBookingAction(
  action: BookingAction,
  id: string,
  body: unknown,
  service: Pick<AdminBookingService, "accept" | "decline" | "cancel" | "changeTime">,
): Promise<ApiResult> {
  if (!UUID.test(id)) return { status: 404, body: { error: "not_found" } };
  const input = body ?? {};
  switch (action) {
    case "accept": {
      const p = acceptSchema.safeParse(input);
      return p.success ? actionResponse(await service.accept(id, p.data)) : invalid(p.error);
    }
    case "decline": {
      const p = decisionSchema.safeParse(input);
      return p.success ? actionResponse(await service.decline(id, p.data)) : invalid(p.error);
    }
    case "cancel": {
      const p = decisionSchema.safeParse(input);
      return p.success ? actionResponse(await service.cancel(id, p.data)) : invalid(p.error);
    }
    case "change-time": {
      const p = changeTimeSchema.safeParse(input);
      return p.success ? actionResponse(await service.changeTime(id, p.data)) : invalid(p.error);
    }
  }
}

export async function handleGetSettings(store: Pick<SettingsStore, "load">): Promise<ApiResult> {
  return { status: 200, body: toSettingsForm(await store.load()) };
}

export async function handlePutSettings(
  body: unknown,
  deps: { store: SettingsStore; afterSave?: () => void },
): Promise<ApiResult> {
  const parsed = adminSettingsSchema.safeParse(body);
  if (!parsed.success) return invalid(parsed.error);
  await deps.store.save(parsed.data);
  deps.afterSave?.();
  return { status: 200, body: toSettingsForm(await deps.store.load()) };
}
