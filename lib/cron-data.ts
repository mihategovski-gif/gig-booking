// Real dependencies of the hourly job: Supabase (secret key), Google, Resend.
import "server-only";
import { adminEmailList } from "./admin-auth";
import type { DateTime } from "luxon";
import { supabaseAdminBookingStore } from "./admin-data";
import { appUrl, supabaseAvailabilityData, supabaseCalendarStatusStore } from "./availability-data";
import { googleCalendarWriter, googleGigsEventLister } from "./calendar";
import { createCalendarHealth } from "./calendar-health";
import { createHourlyJob, type CronStore, type HourlyJob } from "./cron";
import { db } from "./db";
import { ADMIN_BOOKING_COLUMNS, calendarMismatchJson, mapAdminBookingRow } from "./db-mappers";
import { sendEmail } from "./email";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

type Row = Record<string, unknown> & { booking_acts?: { act_id: string }[] | null };
const toBooking = (row: Row) => mapAdminBookingRow(row, (row.booking_acts ?? []).map((a) => a.act_id));
const SELECT = `${ADMIN_BOOKING_COLUMNS}, booking_acts(act_id)`;
const isoOf = (dt: DateTime) => dt.toUTC().toISO()!;
const ids = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

export const supabaseCronStore: CronStore = {
  getBookings: supabaseAdminBookingStore.getBookings,
  setCalendarEvent: supabaseAdminBookingStore.setCalendarEvent,
  markCalendarSyncFailed: supabaseAdminBookingStore.markCalendarSyncFailed,

  async startJob(name, leaseSeconds) {
    const { data, error } = await db().rpc("start_job", { p_name: name, p_lease_seconds: leaseSeconds });
    if (error) fail("start the job", error);
    return data ? String(data) : null;
  },

  async finishJob(name, runId, report) {
    const { error } = await db().rpc("finish_job", { p_name: name, p_run_id: runId, p_report: report });
    if (error) fail("finish the job", error);
  },

  async expireLapsed(limit) {
    const { data, error } = await db().rpc("expire_lapsed_bookings", { p_limit: limit });
    if (error) fail("expire lapsed requests", error);
    return ids(data);
  },

  async needingCalendarSync(now, limit) {
    const { data, error } = await db().rpc("bookings_needing_calendar_sync", { p_now: isoOf(now), p_limit: limit });
    if (error) fail("find calendar writes to retry", error);
    return ids(data);
  },

  async getAdminBookings(bookingIds) {
    if (bookingIds.length === 0) return [];
    const { data, error } = await db().from("bookings").select(SELECT).in("id", bookingIds);
    if (error) fail("read bookings", error);
    return ((data ?? []) as unknown as Row[]).map(toBooking);
  },

  async compareCandidates(now) {
    const [active, flagged] = await Promise.all([
      db().from("bookings").select(SELECT).in("status", ["pending", "accepted"]).gt("ends_at", isoOf(now)),
      db().from("bookings").select(SELECT).not("calendar_mismatch", "is", null),
    ]);
    if (active.error) fail("read bookings", active.error);
    if (flagged.error) fail("read bookings", flagged.error);
    const byId = new Map<string, Row>();
    for (const row of [...(active.data ?? []), ...(flagged.data ?? [])] as unknown as Row[]) byId.set(String(row.id), row);
    return [...byId.values()].map(toBooking);
  },

  async setCalendarMismatch(id, mismatch) {
    const { error } = await db().from("bookings").update({ calendar_mismatch: calendarMismatchJson(mismatch) }).eq("id", id);
    if (error) fail("save the calendar check", error);
  },

  async reviewRequestCandidates(endedBefore, endedAfter, limit) {
    const { data, error } = await db()
      .from("bookings")
      .select("id")
      .eq("status", "accepted")
      .is("review_requested_at", null)
      .not("email", "is", null)
      .lte("ends_at", isoOf(endedBefore))
      .gt("ends_at", isoOf(endedAfter))
      .order("ends_at")
      .limit(limit);
    if (error) fail("find gigs due a review request", error);
    return (data ?? []).map((row) => String(row.id));
  },

  async claimReviewRequest(id, tokenHash, now) {
    const { data, error } = await db()
      .from("bookings")
      .update({ review_token_hash: tokenHash, review_requested_at: isoOf(now) })
      .eq("id", id)
      .eq("status", "accepted")
      .is("review_requested_at", null)
      .select("id");
    if (error) fail("record the review request", error);
    return (data ?? []).length === 1;
  },

  async releaseReviewRequest(id, tokenHash) {
    const { error } = await db()
      .from("bookings")
      .update({ review_token_hash: null, review_requested_at: null })
      .eq("id", id)
      .eq("review_token_hash", tokenHash);
    if (error) fail("undo the review request", error);
  },

  async deleteFinishedBefore(cutoff) {
    const { data, error } = await db()
      .from("bookings")
      .delete()
      .in("status", ["declined", "expired", "cancelled"])
      .lt("ends_at", isoOf(cutoff))
      .select("code");
    if (error) fail("delete old requests", error);
    return (data ?? []).map((row) => String(row.code));
  },

  async deleteClosedEnquiriesBefore(cutoff) {
    const { data, error } = await db()
      .from("enquiries")
      .delete()
      .eq("status", "closed")
      .lt("created_at", isoOf(cutoff))
      .select("id");
    if (error) fail("delete old enquiries", error);
    return (data ?? []).length;
  },

  async pruneRateLimits(before) {
    const { data, error } = await db().rpc("prune_rate_limits", { p_before: isoOf(before) });
    if (error) fail("delete old rate-limit windows", error);
    return Number(data ?? 0);
  },
};

let job: HourlyJob | null = null;

export function hourlyJob(): HourlyJob {
  job ??= createHourlyJob({
    store: supabaseCronStore,
    calendar: googleCalendarWriter(),
    events: googleGigsEventLister(),
    loadConfig: () => supabaseAvailabilityData.loadConfig(),
    sendEmail: (message) => sendEmail(message),
    appUrl: appUrl(),
    health: createCalendarHealth({
      store: supabaseCalendarStatusStore,
      sendEmail: (message) => sendEmail(message),
      adminEmails: adminEmailList(process.env.ADMIN_EMAIL),
      appUrl: appUrl(),
      serviceAccountEmail: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() || "",
    }),
  });
  return job;
}
