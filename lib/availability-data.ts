// Real data sources for the availability service: Supabase for settings,
// bookings and blocked periods, Google for calendars.
import "server-only";
import { adminEmailList } from "./admin-auth";
import { DateTime } from "luxon";
import type { Interval } from "./availability";
import {
  createAvailabilityService,
  type AvailabilityData,
  type AvailabilityService,
  type StoredBooking,
} from "./availability-service";
import { googleCalendarReader } from "./calendar";
import { createCalendarHealth, type CalendarStatusStore } from "./calendar-health";
import { db } from "./db";
import { mapActRow, mapBookableHoursRow, mapCalendarStatusRow, mapSettingsRow, parseTstzRange } from "./db-mappers";
import { sendEmail } from "./email";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not read ${what}${error ? `: ${error.message}` : ""}`);
}

function rangeLiteral(range: Interval): string {
  return `[${range.start.toUTC().toISO()},${range.end.toUTC().toISO()})`;
}

export const supabaseAvailabilityData: AvailabilityData = {
  async loadConfig() {
    const [s, h, a] = await Promise.all([
      db().from("settings").select("*").eq("id", true).maybeSingle(),
      db().from("bookable_hours").select("*").order("weekday"),
      db().from("acts").select("*").order("sort_order"),
    ]);
    if (s.error || !s.data) fail("settings", s.error);
    if (h.error) fail("bookable hours", h.error);
    if (a.error) fail("acts", a.error);
    return {
      settings: mapSettingsRow(s.data),
      bookableHours: (h.data ?? []).map(mapBookableHoursRow),
      acts: (a.data ?? []).map(mapActRow),
    };
  },

  async loadBookings(range) {
    const { data, error } = await db()
      .from("bookings")
      .select("id, status, expires_at, block_range")
      .in("status", ["pending", "accepted"])
      .filter("block_range", "ov", rangeLiteral(range));
    if (error) fail("bookings", error);
    return (data ?? []).map(
      (row): StoredBooking => ({
        id: String(row.id),
        status: row.status,
        expiresAt: DateTime.fromISO(row.expires_at, { zone: "utc" }),
        blockRange: parseTstzRange(row.block_range),
      }),
    );
  },

  async loadBlockedPeriods(range) {
    const { data, error } = await db()
      .from("blocked_periods")
      .select("starts_at, ends_at")
      .lt("starts_at", range.end.toUTC().toISO()!)
      .gt("ends_at", range.start.toUTC().toISO()!);
    if (error) fail("blocked periods", error);
    return (data ?? []).map((row) => ({
      start: DateTime.fromISO(row.starts_at, { zone: "utc" }),
      end: DateTime.fromISO(row.ends_at, { zone: "utc" }),
    }));
  },
};

/** calendar_status (migration 0005): the "calendar access lost" banner and email (section 7.4). */
export const supabaseCalendarStatusStore: CalendarStatusStore = {
  async recordFailure(kind, calendarId, now) {
    const { data, error } = await db().rpc("record_calendar_failure", {
      p_kind: kind,
      p_calendar_id: calendarId,
      p_now: now.toUTC().toISO(),
    });
    if (error) fail("calendar status", error);
    return data === true;
  },
  async recordOk(now) {
    const { error } = await db().rpc("record_calendar_ok", { p_now: now.toUTC().toISO() });
    if (error) fail("calendar status", error);
  },
  async get() {
    const { data, error } = await db().from("calendar_status").select("*").eq("id", true).maybeSingle();
    if (error) fail("calendar status", error);
    return mapCalendarStatusRow(data);
  },
};

export function appUrl(): string {
  return (process.env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

// One service per server instance, so the 60-second calendar cache is shared
// between requests that instance handles.
let service: AvailabilityService | null = null;

export function availabilityService(): AvailabilityService {
  service ??= createAvailabilityService({
    data: supabaseAvailabilityData,
    calendar: googleCalendarReader(),
    health: createCalendarHealth({
      store: supabaseCalendarStatusStore,
      sendEmail: (message) => sendEmail(message),
      adminEmails: adminEmailList(process.env.ADMIN_EMAIL),
      appUrl: appUrl(),
      serviceAccountEmail: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() || "",
    }),
  });
  return service;
}
