// Real dependencies of the admin area: Supabase (secret key), Google, Resend.
// Only reached after the admin session check (lib/admin-session.ts).
import "server-only";
import type { AdminBookingService, AdminBookingStore } from "./admin-bookings";
import { createAdminBookingService } from "./admin-bookings";
import { updateSettingsArgs, type SettingsStore } from "./admin-settings";
import { appUrl, availabilityService, supabaseAvailabilityData, supabaseCalendarStatusStore } from "./availability-data";
import { supabaseBookingStore } from "./bookings-data";
import { googleCalendarWriter } from "./calendar";
import { db } from "./db";
import { ADMIN_BOOKING_COLUMNS, mapAdminBookingRow, parseChangeTimeResult } from "./db-mappers";
import { sendEmail } from "./email";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

type Row = Record<string, unknown> & { booking_acts?: { act_id: string }[] | null };

const toBooking = (row: Row) => mapAdminBookingRow(row, (row.booking_acts ?? []).map((a) => a.act_id));

export const supabaseAdminBookingStore: AdminBookingStore = {
  getBookings: supabaseBookingStore.getBookings,
  setCalendarEvent: supabaseBookingStore.setCalendarEvent,
  markCalendarSyncFailed: supabaseBookingStore.markCalendarSyncFailed,

  async list(statuses) {
    let query = db().from("bookings").select(`${ADMIN_BOOKING_COLUMNS}, booking_acts(act_id)`).order("starts_at");
    if (statuses) query = query.in("status", statuses);
    const { data, error } = await query;
    if (error) fail("read bookings", error);
    return ((data ?? []) as unknown as Row[]).map(toBooking);
  },

  async get(id) {
    const { data, error } = await db()
      .from("bookings")
      .select(`${ADMIN_BOOKING_COLUMNS}, booking_acts(act_id)`)
      .eq("id", id)
      .maybeSingle();
    if (error) fail("read the booking", error);
    return data ? toBooking(data as unknown as Row) : null;
  },

  async decide(id, input) {
    const at = input.now.toUTC().toISO()!;
    let query = db()
      .from("bookings")
      .update({ status: input.to, artist_message: input.message, ...(input.setDecidedAt ? { decided_at: at } : {}) })
      .eq("id", id)
      .in("status", input.from);
    if (input.requireLiveHold) query = query.gt("expires_at", at).gt("starts_at", at);
    const { data, error } = await query.select("id");
    if (error) fail("update the booking", error);
    return (data ?? []).length === 1;
  },

  async changeTime(id, start, end, blockRange) {
    const { data, error } = await db().rpc("change_booking_time", {
      p_id: id,
      p_starts_at: start.toUTC().toISO(),
      p_ends_at: end.toUTC().toISO(),
      p_block_range: `[${blockRange.start.toUTC().toISO()},${blockRange.end.toUTC().toISO()})`,
    });
    if (error) fail("change the time", error);
    return parseChangeTimeResult(data);
  },
};

export const supabaseSettingsStore: SettingsStore = {
  load: () => supabaseAvailabilityData.loadConfig(),
  async save(input) {
    const { error } = await db().rpc("update_admin_settings", updateSettingsArgs(input));
    if (error) fail("save the settings", error);
  },
};

let service: AdminBookingService | null = null;

export function adminBookingService(): AdminBookingService {
  service ??= createAdminBookingService({
    store: supabaseAdminBookingStore,
    availability: availabilityService(),
    loadConfig: () => supabaseAvailabilityData.loadConfig(),
    calendar: googleCalendarWriter(),
    sendEmail: (message) => sendEmail(message),
    appUrl: appUrl(),
  });
  return service;
}

/** Number of pending requests whose hold is still live (sidebar count). */
export async function livePendingCount(): Promise<number> {
  const { count, error } = await db()
    .from("bookings")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString());
  if (error) fail("count requests", error);
  return count ?? 0;
}

export const calendarStatusStore = supabaseCalendarStatusStore;
