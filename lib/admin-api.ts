// The /api/admin/* handlers (plan section 8.2) without Next.js: input checks
// (Zod), calls into the services, response shaping. The routes wrap these in
// the admin session check (lib/admin-session.ts).

import { z } from "zod";
import type { BookingStatus } from "./availability";
import type { ApiResult } from "./availability-api";
import type { AdminActionResult, AdminBooking, AdminBookingService } from "./admin-bookings";
import { adminSettingsSchema, toSettingsForm, type AdminSettings, type SettingsStore } from "./admin-settings";
import { BOOKING_LIMITS } from "./booking-request";
import type { BlockDetails, BlockService } from "./blocks";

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
    cancelledBy: b.cancelledBy,
    cancelReason: b.cancelReason,
    changes: b.changes.map((c) => ({
      actor: c.actor,
      kind: c.kind,
      oldStart: iso(c.oldStart),
      newStart: iso(c.newStart),
      reason: c.reason,
      createdAt: iso(c.createdAt),
    })),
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
/** Cancel: `clientRequested` when the client asked for it, e.g. by phone (plan section 24). */
export const cancelSchema = decisionSchema.extend({ clientRequested: z.boolean().optional() });
export const changeTimeSchema = z.object({
  start: z.iso.datetime({ offset: true, message: "Must be an ISO 8601 date and time" }),
  hours: z
    .number()
    .min(0.25, "At least 15 minutes")
    .max(24, "At most 24 hours")
    .refine((h) => Number.isInteger(Math.round(h * 600) / 10), "Whole minutes only"),
});

const optionalText = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((s) => s || null)
    .refine((s) => s === null || s.length >= min, `At least ${min} characters`);

/**
 * POST /api/admin/bookings: Add gig (plan sections 8.2 and 19). The booking
 * fields of POST /api/bookings, with email, phone and venue address optional,
 * plus force and sendConfirmation. No consent box and no honeypot: only the
 * signed-in artist can send it. Length as for Change time.
 */
export const manualGigSchema = z.object({
  acts: z
    .array(z.string().regex(/^[a-z][a-z0-9_]*$/))
    .min(1, "Choose at least one act")
    .max(10)
    .refine((acts) => new Set(acts).size === acts.length, "Each act may appear only once"),
  start: z.iso.datetime({ offset: true, message: "Must be an ISO 8601 date and time" }),
  hours: changeTimeSchema.shape.hours,
  clientName: z.string().trim().min(1).max(BOOKING_LIMITS.clientName),
  email: z
    .string()
    .trim()
    .max(BOOKING_LIMITS.email)
    .nullish()
    .transform((s) => s || null)
    .pipe(z.email().nullable()),
  phone: optionalText(BOOKING_LIMITS.phone, BOOKING_LIMITS.phoneMin),
  eventType: z.string().trim().min(1).max(BOOKING_LIMITS.eventType),
  venueName: z.string().trim().min(1).max(BOOKING_LIMITS.venueName),
  venueAddress: optionalText(BOOKING_LIMITS.venueAddress),
  guests: z.number().int().positive().max(BOOKING_LIMITS.guestsMax).nullish().transform((g) => g ?? null),
  notes: optionalText(BOOKING_LIMITS.notes),
  locale: z.enum(["mk", "en"]),
  force: z.boolean().optional(),
  sendConfirmation: z.boolean().optional(),
  /** "Create gig" on an enquiry (section 23). */
  enquiryId: z.string().regex(UUID, "Unknown enquiry").nullish(),
});

export async function handleCreateManualGig(body: unknown, service: Pick<AdminBookingService, "createManualGig">): Promise<ApiResult> {
  const p = manualGigSchema.safeParse(body ?? {});
  if (!p.success) return invalid(p.error);
  const result = await service.createManualGig(p.data);
  if (!result.ok) return actionResponse(result);
  const out: Record<string, unknown> = { booking: adminBookingJson(result.booking) };
  if (result.enquiryLinked !== undefined) out.enquiryLinked = result.enquiryLinked;
  return { status: 201, body: out };
}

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
      const p = cancelSchema.safeParse(input);
      return p.success ? actionResponse(await service.cancel(id, p.data)) : invalid(p.error);
    }
    case "change-time": {
      const p = changeTimeSchema.safeParse(input);
      return p.success ? actionResponse(await service.changeTime(id, p.data)) : invalid(p.error);
    }
  }
}

// ---------------------------------------------------------------------------
// Blocked dates (plan sections 8.2 and 20)
// ---------------------------------------------------------------------------

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be a date (YYYY-MM-DD)");
const localTime = z.string().regex(/^\d{2}:\d{2}$/, "Must be a time (HH:MM)");

export const blockSchema = z
  .object({
    fromDate: localDate,
    toDate: localDate,
    wholeDays: z.boolean(),
    startTime: localTime.nullish(),
    endTime: localTime.nullish(),
    note: z.string().trim().max(200, "At most 200 characters").nullish(),
  })
  .superRefine((b, ctx) => {
    if (b.wholeDays) return;
    if (!b.startTime) ctx.addIssue({ code: "custom", path: ["startTime"], message: "Needed unless the block is whole days" });
    if (!b.endTime) ctx.addIssue({ code: "custom", path: ["endTime"], message: "Needed unless the block is whole days" });
  });

/** A block as admin receives it. The note is private: it only ever goes to admin. */
export function blockJson(d: BlockDetails) {
  return {
    id: d.block.id,
    start: iso(d.block.start),
    end: iso(d.block.end),
    note: d.block.note,
    ...d.form,
    overlapping: d.overlapping.map((b) => ({
      code: b.code,
      status: b.status,
      source: b.source,
      start: iso(b.start),
      end: iso(b.end),
      clientName: b.clientName,
      eventType: b.eventType,
      acts: b.actIds,
    })),
  };
}

export type BlockJson = ReturnType<typeof blockJson>;

export async function handleListBlocks(service: Pick<BlockService, "list">): Promise<ApiResult> {
  return { status: 200, body: { blocks: (await service.list()).map(blockJson) } };
}

export async function handleSaveBlock(
  id: string | null,
  body: unknown,
  service: Pick<BlockService, "create" | "update">,
): Promise<ApiResult> {
  if (id !== null && !UUID.test(id)) return { status: 404, body: { error: "not_found" } };
  const p = blockSchema.safeParse(body ?? {});
  if (!p.success) return invalid(p.error);
  const result = id === null ? await service.create(p.data) : await service.update(id, p.data);
  if (!result.ok) {
    const out: Record<string, unknown> = { ...result };
    delete out.ok;
    delete out.status;
    return { status: result.status, body: out };
  }
  return { status: id === null ? 201 : 200, body: { block: blockJson(result) } };
}

export async function handleDeleteBlock(id: string, service: Pick<BlockService, "remove">): Promise<ApiResult> {
  if (!UUID.test(id)) return { status: 404, body: { error: "not_found" } };
  const result = await service.remove(id);
  return result.ok ? { status: 200, body: { ok: true } } : { status: 404, body: { error: "not_found" } };
}

/**
 * Warnings shown with the settings. The contact email is shown to clients, so
 * it should not be an address that can sign in to admin (plan section 24).
 * Only a yes or no leaves the server, never the ADMIN_EMAIL addresses.
 */
export function settingsWarnings(s: AdminSettings, isAdminEmail: (email: string) => boolean = () => false) {
  return { contactEmailIsAdmin: s.settings.contactEmail !== null && isAdminEmail(s.settings.contactEmail) };
}

export type SettingsWarnings = ReturnType<typeof settingsWarnings>;

export async function handleGetSettings(
  store: Pick<SettingsStore, "load">,
  isAdminEmail?: (email: string) => boolean,
): Promise<ApiResult> {
  const settings = await store.load();
  return { status: 200, body: { ...toSettingsForm(settings), warnings: settingsWarnings(settings, isAdminEmail) } };
}

export async function handlePutSettings(
  body: unknown,
  deps: { store: SettingsStore; afterSave?: () => void; isAdminEmail?: (email: string) => boolean },
): Promise<ApiResult> {
  const parsed = adminSettingsSchema.safeParse(body);
  if (!parsed.success) return invalid(parsed.error);
  await deps.store.save(parsed.data);
  deps.afterSave?.();
  const settings = await deps.store.load();
  return { status: 200, body: { ...toSettingsForm(settings), warnings: settingsWarnings(settings, deps.isAdminEmail) } };
}
