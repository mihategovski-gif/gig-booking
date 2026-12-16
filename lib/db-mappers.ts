// Database rows (snake_case, as returned by Supabase/PostgREST or pg) to the
// camelCase domain types in lib/types.ts. Pure functions.
import { DateTime } from "luxon";
import type { BookingStatus, Interval } from "./availability";
import type { AdminBooking, BookingChange, CalendarMismatch, ChangeTimeDbResult, ManualGigDbResult, NewManualGigRow } from "./admin-bookings";
import type { ClientBooking, ClientCancelDbResult, ClientRescheduleDbResult } from "./client-changes";
import type { Block, OverlappingBooking } from "./blocks";
import type { CalendarStatus } from "./calendar-health";
import type { Enquiry, EnquiryStatus } from "./enquiries";
import type { GalleryItem, GalleryPatch, NewGalleryRow } from "./gallery";
import type { InsertResult, NewBookingRow, StoredBookingDetails } from "./bookings";
import type { AdminReview, PublicReview, ReviewLinkBooking, ReviewStats, SubmitResult } from "./reviews";
import { VIDEO_HOSTS, type Act, type BookableHours, type Settings, type VideoHost } from "./types";

type Row = Record<string, unknown>;

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) throw new Error(`Expected a number, got ${String(v)}`);
  return n;
};

export function mapSettingsRow(row: Row): Settings {
  return {
    timezone: String(row.timezone),
    slotStepMin: num(row.slot_step_min),
    durationStepMin: num(row.duration_step_min),
    minHours: num(row.min_hours),
    maxHours: num(row.max_hours),
    minNoticeHours: num(row.min_notice_hours),
    horizonDays: num(row.horizon_days),
    pendingExpiryHours: num(row.pending_expiry_hours),
    reviewLinkDays: num(row.review_link_days),
    retentionMonths: row.retention_months == null ? 12 : num(row.retention_months),
    enquiryRetentionMonths: row.enquiry_retention_months == null ? 12 : num(row.enquiry_retention_months),
    galleryMaxUploadMb: row.gallery_max_upload_mb == null ? 8 : num(row.gallery_max_upload_mb),
    videoHosts: Array.isArray(row.video_hosts)
      ? row.video_hosts.map(String).filter((h): h is VideoHost => (VIDEO_HOSTS as readonly string[]).includes(h))
      : [...VIDEO_HOSTS],
    blockingCalendarIds: Array.isArray(row.blocking_calendar_ids) ? row.blocking_calendar_ids.map(String) : [],
    gigsCalendarId: row.gigs_calendar_id == null ? null : String(row.gigs_calendar_id),
    socialLinks: (row.social_links as Record<string, string> | null) ?? {},
    serviceArea: String(row.service_area ?? ""),
    clientChangeDays: row.client_change_days == null ? 3 : num(row.client_change_days),
    contactEmail: row.contact_email == null || String(row.contact_email).trim() === "" ? null : String(row.contact_email),
    contactPhone: row.contact_phone == null || String(row.contact_phone).trim() === "" ? null : String(row.contact_phone),
  };
}

export function mapBookableHoursRow(row: Row): BookableHours {
  return {
    weekday: num(row.weekday),
    opensAt: String(row.opens_at),
    closesAt: String(row.closes_at),
    isClosed: Boolean(row.is_closed),
  };
}

export function mapActRow(row: Row): Act {
  return {
    id: String(row.id),
    nameMk: String(row.name_mk),
    nameEn: String(row.name_en),
    descriptionMk: String(row.description_mk ?? ""),
    descriptionEn: String(row.description_en ?? ""),
    setupMin: num(row.setup_min),
    teardownMin: num(row.teardown_min),
    isActive: Boolean(row.is_active),
    sortOrder: num(row.sort_order),
  };
}

/**
 * Parses a Postgres tstzrange literal such as
 * `["2027-06-12 16:30:00+00","2027-06-12 23:00:00+00")`. Bookings always store
 * finite, half-open ranges, so the bound brackets are not needed.
 */
export function parseTstzRange(literal: string): Interval {
  const match = /^[[(]"?([^",]+)"?,"?([^",]+)"?[\])]$/.exec(literal.trim());
  if (!match) throw new Error("Unexpected range format");
  const parse = (s: string) => {
    const iso = DateTime.fromISO(s.replace(" ", "T"), { setZone: true });
    const dt = iso.isValid ? iso : DateTime.fromSQL(s, { setZone: true });
    if (!dt.isValid) throw new Error("Unexpected timestamp in range");
    return dt.toUTC();
  };
  return { start: parse(match[1]), end: parse(match[2]) };
}

/** A bookings row (plus its act ids) to what emails and calendar events need. */
export function mapBookingDetailsRow(row: Row, actIds: string[]): StoredBookingDetails {
  const ts = (v: unknown) => {
    const dt = v instanceof Date ? DateTime.fromJSDate(v) : DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true });
    if (!dt.isValid) throw new Error("Unexpected timestamp");
    return dt.toUTC();
  };
  const optText = (v: unknown) => (v == null ? null : String(v));
  return {
    id: String(row.id),
    code: String(row.code),
    locale: row.locale === "en" ? "en" : "mk",
    actIds,
    start: ts(row.starts_at),
    end: ts(row.ends_at),
    expiresAt: ts(row.expires_at),
    eventType: String(row.event_type),
    venueName: String(row.venue_name),
    venueAddress: optText(row.venue_address),
    clientName: String(row.client_name),
    email: optText(row.email),
    phone: optText(row.phone),
    guests: row.guests == null ? null : num(row.guests),
    notes: optText(row.notes),
    googleEventId: optText(row.google_event_id),
  };
}

/** Arguments of create_booking_request (migration 0003), by name. */
export function createBookingRequestArgs(row: NewBookingRow) {
  const iso = (dt: DateTime) => dt.toUTC().toISO()!;
  return {
    p_code: row.code,
    p_starts_at: iso(row.startsAt),
    p_ends_at: iso(row.endsAt),
    p_block_range: `[${iso(row.blockRange.start)},${iso(row.blockRange.end)})`,
    p_expires_at: iso(row.expiresAt),
    p_client_name: row.clientName,
    p_email: row.email,
    p_phone: row.phone,
    p_event_type: row.eventType,
    p_venue_name: row.venueName,
    p_venue_address: row.venueAddress,
    p_guests: row.guests,
    p_notes: row.notes,
    p_locale: row.locale,
    p_act_ids: row.actIds,
  };
}

/** The jsonb returned by create_booking_request. */
export function parseInsertResult(value: unknown): InsertResult {
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown> | null;
  const expired = Array.isArray(v?.expired) ? v.expired.map(String) : [];
  switch (v?.result) {
    case "created":
    case "duplicate":
      return { result: v.result, id: String(v.id), code: String(v.code), expired };
    case "slot_taken":
    case "code_taken":
      return { result: v.result, expired };
    default:
      throw new Error("Unexpected result from create_booking_request");
  }
}

/** A bookings row (with block_range as text and its act ids) to what admin shows. */
export function mapAdminBookingRow(row: Row, actIds: string[]): AdminBooking {
  const base = mapBookingDetailsRow(row, actIds);
  const ts = (v: unknown) => {
    const dt = v instanceof Date ? DateTime.fromJSDate(v) : DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true });
    if (!dt.isValid) throw new Error("Unexpected timestamp");
    return dt.toUTC();
  };
  return {
    ...base,
    status: String(row.status) as BookingStatus,
    source: row.source === "manual" ? "manual" : "web",
    blockRange: parseTstzRange(String(row.block_range)),
    createdAt: ts(row.created_at),
    decidedAt: row.decided_at == null ? null : ts(row.decided_at),
    artistMessage: row.artist_message == null ? null : String(row.artist_message),
    calendarSyncFailed: Boolean(row.calendar_sync_failed),
    calendarMismatch: parseCalendarMismatch(row.calendar_mismatch),
    cancelledBy: row.cancelled_by === "client" ? "client" : row.cancelled_by === "artist" ? "artist" : null,
    cancelReason: row.cancel_reason == null ? null : String(row.cancel_reason),
    changes: parseBookingChanges(row.booking_changes),
  };
}

/** booking_changes rows (nested select or json_agg), oldest first. Unknown shapes are skipped. */
export function parseBookingChanges(value: unknown): BookingChange[] {
  const list = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>[] | null;
  if (!Array.isArray(list)) return [];
  const ts = (x: unknown) => {
    if (x == null) return null;
    const dt = x instanceof Date ? DateTime.fromJSDate(x) : DateTime.fromISO(String(x).replace(" ", "T"), { setZone: true });
    return dt.isValid ? dt.toUTC() : null;
  };
  const out: BookingChange[] = [];
  for (const c of list) {
    const oldStart = ts(c.old_starts_at);
    const createdAt = ts(c.created_at);
    if ((c.actor !== "artist" && c.actor !== "client") || !oldStart || !createdAt) continue;
    if (c.kind !== "cancel" && c.kind !== "withdraw" && c.kind !== "reschedule") continue;
    out.push({ actor: c.actor, kind: c.kind, oldStart, newStart: ts(c.new_starts_at), reason: c.reason == null ? null : String(c.reason), createdAt });
  }
  return out.sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());
}

/** bookings.calendar_mismatch (jsonb, migration 0006). Unknown shapes read as null. */
export function parseCalendarMismatch(value: unknown): CalendarMismatch | null {
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown> | null;
  if (!v || typeof v !== "object") return null;
  if (v.kind !== "missing" && v.kind !== "moved" && v.kind !== "extra") return null;
  const ts = (x: unknown) => {
    if (x == null) return null;
    const dt = DateTime.fromISO(String(x).replace(" ", "T"), { setZone: true });
    return dt.isValid ? dt.toUTC() : null;
  };
  return { kind: v.kind, detectedAt: ts(v.detected_at) ?? DateTime.fromMillis(0, { zone: "utc" }), eventStart: ts(v.event_start), eventEnd: ts(v.event_end) };
}

/** A mismatch as stored in bookings.calendar_mismatch. */
export function calendarMismatchJson(m: CalendarMismatch | null): Record<string, string | null> | null {
  if (!m) return null;
  const iso = (dt: DateTime | null) => (dt ? dt.toUTC().toISO({ suppressMilliseconds: true }) : null);
  return { kind: m.kind, detected_at: iso(m.detectedAt), event_start: iso(m.eventStart), event_end: iso(m.eventEnd) };
}

/** Columns admin reads, for Supabase selects. */
export const ADMIN_BOOKING_COLUMNS =
  "id, code, source, status, locale, starts_at, ends_at, block_range, expires_at, event_type, venue_name, venue_address, " +
  "client_name, email, phone, guests, notes, artist_message, decided_at, google_event_id, calendar_sync_failed, calendar_mismatch, created_at, " +
  "cancelled_by, cancel_reason, booking_changes(actor, kind, old_starts_at, new_starts_at, reason, created_at)";

/** The jsonb returned by change_booking_time (migration 0005). */
export function parseChangeTimeResult(value: unknown): ChangeTimeDbResult {
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown> | null;
  const expired = Array.isArray(v?.expired) ? v.expired.map(String) : [];
  const ts = (x: unknown) => DateTime.fromISO(String(x).replace(" ", "T"), { setZone: true }).toUTC();
  switch (v?.result) {
    case "changed":
      return { result: "changed", oldStart: ts(v.old_starts_at), oldEnd: ts(v.old_ends_at), expired };
    case "slot_taken":
      return { result: "slot_taken", clashCode: v.clash_code == null ? null : String(v.clash_code), expired };
    case "not_accepted":
      return { result: "not_accepted", status: String(v.status) };
    case "not_found":
      return { result: "not_found" };
    default:
      throw new Error("Unexpected result from change_booking_time");
  }
}

// ---------------------------------------------------------------------------
// Manual gigs and blocked dates (milestone 9)
// ---------------------------------------------------------------------------

/** Arguments of create_manual_gig (migration 0008), by name. */
export function createManualGigArgs(row: NewManualGigRow) {
  const iso = (dt: DateTime) => dt.toUTC().toISO()!;
  return {
    p_code: row.code,
    p_starts_at: iso(row.startsAt),
    p_ends_at: iso(row.endsAt),
    p_block_range: `[${iso(row.blockRange.start)},${iso(row.blockRange.end)})`,
    p_client_name: row.clientName,
    p_email: row.email,
    p_phone: row.phone,
    p_event_type: row.eventType,
    p_venue_name: row.venueName,
    p_venue_address: row.venueAddress,
    p_guests: row.guests,
    p_notes: row.notes,
    p_locale: row.locale,
    p_act_ids: row.actIds,
  };
}

/** The jsonb returned by create_manual_gig. */
export function parseManualGigResult(value: unknown): ManualGigDbResult {
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown> | null;
  const expired = Array.isArray(v?.expired) ? v.expired.map(String) : [];
  switch (v?.result) {
    case "created":
      return { result: "created", id: String(v.id), code: String(v.code), expired };
    case "slot_taken":
      return { result: "slot_taken", clashCode: v.clash_code == null ? null : String(v.clash_code), expired };
    case "code_taken":
      return { result: "code_taken", expired };
    default:
      throw new Error("Unexpected result from create_manual_gig");
  }
}

/** A blocked_periods row. */
export function mapBlockRow(row: Row): Block {
  const ts = (v: unknown) => {
    const dt = v instanceof Date ? DateTime.fromJSDate(v) : DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true });
    if (!dt.isValid) throw new Error("Unexpected timestamp");
    return dt.toUTC();
  };
  return {
    id: String(row.id),
    start: ts(row.starts_at),
    end: ts(row.ends_at),
    note: row.note == null ? null : String(row.note),
    createdAt: ts(row.created_at),
  };
}

/** A bookings row (plus its act ids) to the warning shown for a block (edge case 15). */
export function mapOverlappingBookingRow(row: Row, actIds: string[]): OverlappingBooking {
  const base = mapBookingDetailsRow(row, actIds);
  return {
    id: base.id,
    code: base.code,
    status: String(row.status) as BookingStatus,
    source: row.source === "manual" ? "manual" : "web",
    start: base.start,
    end: base.end,
    clientName: base.clientName,
    eventType: base.eventType,
    actIds,
  };
}

/** The single calendar_status row (migration 0005). */
export function mapCalendarStatusRow(row: Row | null | undefined): CalendarStatus {
  const ts = (v: unknown) =>
    v == null ? null : (v instanceof Date ? DateTime.fromJSDate(v) : DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true })).toUTC();
  const kind = row?.failure_kind;
  return {
    failureKind: kind === "permission" || kind === "not_found" ? kind : null,
    calendarId: row?.failure_calendar_id == null ? null : String(row.failure_calendar_id),
    failingSince: ts(row?.failing_since),
    lastFailureAt: ts(row?.last_failure_at),
  };
}

// ---------------------------------------------------------------------------
// Reviews (milestone 8)
// ---------------------------------------------------------------------------

const tsOf = (v: unknown): DateTime => {
  const dt = v instanceof Date ? DateTime.fromJSDate(v) : DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true });
  if (!dt.isValid) throw new Error("Unexpected timestamp");
  return dt.toUTC();
};

/** A bookings row found by its review token hash, plus its act ids and whether it has a review. */
export function mapReviewLinkRow(row: Row, actIds: string[], hasReview: boolean): ReviewLinkBooking {
  return {
    id: String(row.id),
    code: String(row.code),
    status: String(row.status) as BookingStatus,
    locale: row.locale === "en" ? "en" : "mk",
    actIds,
    start: tsOf(row.starts_at),
    end: tsOf(row.ends_at),
    eventType: String(row.event_type),
    venueName: String(row.venue_name),
    clientName: String(row.client_name),
    hasReview,
  };
}

/**
 * A reviews row with its booking's columns alongside (flat: code,
 * client_name, event_type, starts_at, ends_at) and the booking's act ids.
 */
export function mapAdminReviewRow(row: Row, actIds: string[]): AdminReview {
  const status = String(row.status);
  return {
    id: String(row.id),
    bookingId: String(row.booking_id),
    code: String(row.code),
    rating: num(row.rating),
    body: String(row.body),
    displayName: String(row.display_name),
    status: status === "approved" || status === "hidden" ? status : "pending",
    artistReply: row.artist_reply == null ? null : String(row.artist_reply),
    createdAt: tsOf(row.created_at),
    decidedAt: row.decided_at == null ? null : tsOf(row.decided_at),
    clientName: String(row.client_name),
    eventType: String(row.event_type),
    start: tsOf(row.starts_at),
    end: tsOf(row.ends_at),
    actIds,
  };
}

/** A published_reviews row (migration 0007 adds gig_starts_at). */
export function mapPublicReviewRow(row: Row): PublicReview {
  return {
    id: String(row.id),
    rating: num(row.rating),
    body: String(row.body),
    displayName: String(row.display_name),
    artistReply: row.artist_reply == null ? null : String(row.artist_reply),
    createdAt: tsOf(row.created_at),
    eventType: String(row.event_type),
    gigStart: tsOf(row.gig_starts_at ?? row.gig_month),
    actIds: Array.isArray(row.act_ids) ? row.act_ids.map(String) : [],
  };
}

/** The review_stats row. */
export function mapReviewStatsRow(row: Row | null | undefined): ReviewStats {
  const count = row?.review_count == null ? 0 : num(row.review_count);
  return { count, average: count > 0 && row?.average_rating != null ? Math.round(num(row.average_rating) * 10) / 10 : null };
}

/** The jsonb returned by submit_review (migration 0007). */
export function parseSubmitReviewResult(value: unknown): SubmitResult {
  const v = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown> | null;
  switch (v?.result) {
    case "created":
      return { result: "created", id: String(v.id) };
    case "exists":
    case "invalid":
      return { result: v.result };
    default:
      throw new Error("Unexpected result from submit_review");
  }
}

/** Columns admin reads for a review, for Supabase selects (the booking's columns are embedded). */
export const ADMIN_REVIEW_SELECT =
  "id, booking_id, rating, body, display_name, status, artist_reply, created_at, decided_at, " +
  "bookings!inner(code, client_name, event_type, starts_at, ends_at, booking_acts(act_id))";

// ---------------------------------------------------------------------------
// Enquiries (milestone 10)
// ---------------------------------------------------------------------------

/**
 * An enquiries row. The linked gig's code comes from Supabase's embedded
 * `booking: { code }` or a plain `booking_code` column. `desired_date` must
 * arrive as text (YYYY-MM-DD): select it as `desired_date::text` where a
 * driver would turn it into a Date.
 */
export function mapEnquiryRow(row: Row): Enquiry {
  const status = String(row.status);
  const embedded = row.booking as { code?: unknown } | null | undefined;
  const code = row.booking_code ?? embedded?.code ?? null;
  return {
    id: String(row.id),
    status: (["new", "answered", "closed"].includes(status) ? status : "new") as EnquiryStatus,
    desiredDate: String(row.desired_date).slice(0, 10),
    preferredStart: row.preferred_start == null ? null : String(row.preferred_start).slice(0, 5),
    hours: row.hours == null ? null : num(row.hours),
    actIds: Array.isArray(row.act_ids) ? row.act_ids.map(String) : [],
    clientName: String(row.client_name),
    email: String(row.email),
    phone: row.phone == null ? null : String(row.phone),
    message: row.message == null ? null : String(row.message),
    locale: row.locale === "en" ? "en" : "mk",
    bookingId: row.booking_id == null ? null : String(row.booking_id),
    bookingCode: code == null ? null : String(code),
    createdAt: tsOf(row.created_at).toUTC(),
  };
}

// ---------------------------------------------------------------------------
// Gallery (plan section 21)
// ---------------------------------------------------------------------------

const intOrNull = (v: unknown): number | null => (v == null ? null : num(v));

export function mapGalleryRow(row: Row): GalleryItem {
  return {
    id: String(row.id),
    kind: row.kind === "video" ? "video" : "image",
    imagePath: row.image_path == null ? null : String(row.image_path),
    videoUrl: row.video_url == null ? null : String(row.video_url),
    imageWidth: intOrNull(row.image_width),
    imageHeight: intOrNull(row.image_height),
    captionMk: String(row.caption_mk ?? ""),
    captionEn: String(row.caption_en ?? ""),
    eventType: row.event_type == null ? null : String(row.event_type),
    actId: row.act_id == null ? null : String(row.act_id),
    sortOrder: num(row.sort_order),
    isPublished: Boolean(row.is_published),
    createdAt: tsOf(row.created_at).toUTC(),
  };
}

/** gallery_items columns for an insert or update (only the keys given). */
export function galleryColumns(row: NewGalleryRow | GalleryPatch): Record<string, unknown> {
  const map: Record<string, string> = {
    kind: "kind",
    imagePath: "image_path",
    videoUrl: "video_url",
    imageWidth: "image_width",
    imageHeight: "image_height",
    captionMk: "caption_mk",
    captionEn: "caption_en",
    eventType: "event_type",
    actId: "act_id",
    sortOrder: "sort_order",
    isPublished: "is_published",
  };
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined || !(key in map)) continue;
    out[map[key]] = typeof value === "string" && (key === "captionMk" || key === "captionEn") ? value.trim() : value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Client cancel and reschedule (milestone 13)
// ---------------------------------------------------------------------------

/** Columns the client's actions read, for Supabase selects. */
export const CLIENT_BOOKING_COLUMNS =
  "id, code, status, locale, starts_at, ends_at, expires_at, event_type, venue_name, venue_address, client_name, email, phone, " +
  "guests, notes, artist_message, google_event_id, cancelled_by, manage_token_hash, manage_token_expires_at";

/** A bookings row (plus its act ids) to what the client's actions need. */
export function mapClientBookingRow(row: Row, actIds: string[]): ClientBooking {
  const base = mapBookingDetailsRow(row, actIds);
  const expires = row.manage_token_expires_at;
  const expiresAt =
    expires == null
      ? null
      : (expires instanceof Date ? DateTime.fromJSDate(expires) : DateTime.fromISO(String(expires).replace(" ", "T"), { setZone: true })).toUTC();
  return {
    ...base,
    status: String(row.status) as BookingStatus,
    artistMessage: row.artist_message == null ? null : String(row.artist_message),
    cancelledBy: row.cancelled_by === "client" ? "client" : row.cancelled_by === "artist" ? "artist" : null,
    withdrawn: parseBookingChanges(row.booking_changes).some((c) => c.kind === "withdraw"),
    manageTokenHash: row.manage_token_hash == null ? null : String(row.manage_token_hash),
    manageTokenExpiresAt: expiresAt && expiresAt.isValid ? expiresAt : null,
  };
}

const jsonValue = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown> | null;

/** The jsonb returned by client_cancel_booking (migration 0012). */
export function parseClientCancelResult(value: unknown): ClientCancelDbResult {
  const v = jsonValue(value);
  switch (v?.result) {
    case "cancelled":
    case "withdrawn":
    case "invalid_link":
    case "not_changeable":
    case "too_late":
    case "not_found":
      return { result: v.result };
    default:
      throw new Error("Unexpected result from client_cancel_booking");
  }
}

/** The jsonb returned by client_reschedule_booking (migration 0012). */
export function parseClientRescheduleResult(value: unknown): ClientRescheduleDbResult {
  const v = jsonValue(value);
  const expired = Array.isArray(v?.expired) ? v.expired.map(String) : [];
  const ts = (x: unknown) => DateTime.fromISO(String(x).replace(" ", "T"), { setZone: true }).toUTC();
  switch (v?.result) {
    case "changed":
      return { result: "changed", oldStart: ts(v.old_starts_at), oldEnd: ts(v.old_ends_at), expired };
    case "slot_taken":
      return { result: "slot_taken", clashCode: v.clash_code == null ? null : String(v.clash_code), expired };
    case "invalid_link":
    case "not_changeable":
    case "too_late":
    case "too_soon":
    case "invalid":
    case "not_found":
      return { result: v.result };
    default:
      throw new Error("Unexpected result from client_reschedule_booking");
  }
}
