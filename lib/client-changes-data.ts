// Real dependencies of the client's cancel and reschedule (plan section 24):
// Supabase (secret key), Google for the Gigs calendar, Resend for email.
import "server-only";
import { adminEmailList } from "./admin-auth";
import { appUrl, availabilityService, supabaseAvailabilityData } from "./availability-data";
import { supabaseBookingStore } from "./bookings-data";
import { googleCalendarWriter } from "./calendar";
import { createClientChangeService, type ClientChangeService, type ClientChangeStore } from "./client-changes";
import { db } from "./db";
import { CLIENT_BOOKING_COLUMNS, mapClientBookingRow, parseClientCancelResult, parseClientRescheduleResult } from "./db-mappers";
import { sendEmail } from "./email";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

const iso = (dt: { toUTC(): { toISO(): string | null } }) => dt.toUTC().toISO();

export const supabaseClientChangeStore: ClientChangeStore = {
  getBookings: supabaseBookingStore.getBookings,
  setCalendarEvent: supabaseBookingStore.setCalendarEvent,
  markCalendarSyncFailed: supabaseBookingStore.markCalendarSyncFailed,

  async getByCode(code) {
    const { data, error } = await db()
      .from("bookings")
      .select(`${CLIENT_BOOKING_COLUMNS}, booking_acts(act_id), booking_changes(actor, kind, old_starts_at, new_starts_at, reason, created_at)`)
      .eq("code", code)
      .maybeSingle();
    if (error) fail("read the booking", error);
    if (!data) return null;
    const row = data as unknown as Record<string, unknown> & { booking_acts: { act_id: string }[] | null };
    return mapClientBookingRow(row, (row.booking_acts ?? []).map((a) => a.act_id));
  },

  async issueToken(id, hash, expiresAt, notBefore) {
    const { data, error } = await db().rpc("issue_manage_token", {
      p_id: id,
      p_hash: hash,
      p_expires_at: iso(expiresAt),
      p_not_before: iso(notBefore),
    });
    if (error) fail("store the change link", error);
    return data === true;
  },

  async cancel(id, hash, reason, now) {
    const { data, error } = await db().rpc("client_cancel_booking", {
      p_id: id,
      p_token_hash: hash,
      p_reason: reason,
      p_now: iso(now),
    });
    if (error) fail("cancel the booking", error);
    return parseClientCancelResult(data);
  },

  async reschedule(id, hash, start, end, blockRange, now) {
    const { data, error } = await db().rpc("client_reschedule_booking", {
      p_id: id,
      p_token_hash: hash,
      p_starts_at: iso(start),
      p_ends_at: iso(end),
      p_block_range: `[${iso(blockRange.start)},${iso(blockRange.end)})`,
      p_now: iso(now),
    });
    if (error) fail("move the booking", error);
    return parseClientRescheduleResult(data);
  },
};

let service: ClientChangeService | null = null;

export function clientChangeService(): ClientChangeService {
  service ??= createClientChangeService({
    store: supabaseClientChangeStore,
    availability: availabilityService(),
    loadConfig: () => supabaseAvailabilityData.loadConfig(),
    calendar: googleCalendarWriter(),
    sendEmail: (message) => sendEmail(message),
    appUrl: appUrl(),
    adminEmails: adminEmailList(process.env.ADMIN_EMAIL),
  });
  return service;
}
