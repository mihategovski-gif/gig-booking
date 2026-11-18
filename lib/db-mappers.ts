// Database rows (snake_case, as returned by Supabase/PostgREST or pg) to the
// camelCase domain types in lib/types.ts. Pure functions.
import { DateTime } from "luxon";
import type { Interval } from "./availability";
import type { Act, BookableHours, Settings } from "./types";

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
    blockingCalendarIds: Array.isArray(row.blocking_calendar_ids) ? row.blocking_calendar_ids.map(String) : [],
    gigsCalendarId: row.gigs_calendar_id == null ? null : String(row.gigs_calendar_id),
    socialLinks: (row.social_links as Record<string, string> | null) ?? {},
    serviceArea: String(row.service_area ?? ""),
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
