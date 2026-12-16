// Real dependencies of the admin area: Supabase (secret key), Google, Resend.
// Only reached after the admin session check (lib/admin-session.ts).
import "server-only";
import type { DateTime } from "luxon";
import type { AdminBookingService, AdminBookingStore } from "./admin-bookings";
import { createAdminBookingService } from "./admin-bookings";
import type { Interval } from "./availability";
import { createBlockService, type BlockService, type BlockStore, type OverlappingBooking } from "./blocks";
import { updateSettingsArgs, type SettingsStore } from "./admin-settings";
import { appUrl, availabilityService, supabaseAvailabilityData, supabaseCalendarStatusStore } from "./availability-data";
import { supabaseBookingStore } from "./bookings-data";
import { googleCalendarWriter } from "./calendar";
import { db } from "./db";
import {
  ADMIN_BOOKING_COLUMNS,
  createManualGigArgs,
  mapAdminBookingRow,
  mapBlockRow,
  mapOverlappingBookingRow,
  parseChangeTimeResult,
  parseManualGigResult,
} from "./db-mappers";
import { sendEmail } from "./email";
import { supabaseEnquiryStore } from "./enquiries-data";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

type Row = Record<string, unknown> & { booking_acts?: { act_id: string }[] | null };

const rangeLiteral = (r: Interval) => `[${r.start.toUTC().toISO()},${r.end.toUTC().toISO()})`;

/**
 * Accepted bookings, and pending ones whose hold is live at `now`, whose
 * block_range overlaps `range`, soonest first. Lapsed holds are free
 * (section 6.2), so they are left out.
 */
async function activeBookingsIn(range: Interval, now: DateTime): Promise<Row[]> {
  const { data, error } = await db()
    .from("bookings")
    .select(`${ADMIN_BOOKING_COLUMNS}, booking_acts(act_id)`)
    .in("status", ["pending", "accepted"])
    .filter("block_range", "ov", rangeLiteral(range))
    .order("starts_at");
  if (error) fail("read bookings", error);
  const at = now.toMillis();
  return ((data ?? []) as unknown as Row[]).filter(
    (row) => row.status === "accepted" || new Date(String(row.expires_at)).getTime() > at,
  );
}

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
      .update({
        status: input.to,
        artist_message: input.message,
        ...(input.setDecidedAt ? { decided_at: at } : {}),
        ...(input.cancelledBy ? { cancelled_by: input.cancelledBy } : {}),
      })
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

  async insertManualGig(row) {
    const { data, error } = await db().rpc("create_manual_gig", createManualGigArgs(row));
    if (error) fail("add the gig", error);
    return parseManualGigResult(data);
  },

  async findActiveClash(range, now) {
    const rows = await activeBookingsIn(range, now);
    return rows.length > 0 ? String(rows[0].code) : null;
  },
};

/** blocked_periods (plan section 20). Never written to Google. */
export const supabaseBlockStore: BlockStore = {
  async listCurrent(now) {
    const { data, error } = await db()
      .from("blocked_periods")
      .select("*")
      .gt("ends_at", now.toUTC().toISO()!)
      .order("starts_at");
    if (error) fail("read blocked dates", error);
    return (data ?? []).map(mapBlockRow);
  },

  async get(id) {
    const { data, error } = await db().from("blocked_periods").select("*").eq("id", id).maybeSingle();
    if (error) fail("read the block", error);
    return data ? mapBlockRow(data) : null;
  },

  async insert(range, note) {
    const { data, error } = await db()
      .from("blocked_periods")
      .insert({ starts_at: range.start.toUTC().toISO(), ends_at: range.end.toUTC().toISO(), note })
      .select("*")
      .single();
    if (error || !data) fail("save the block", error);
    return mapBlockRow(data);
  },

  async update(id, range, note) {
    const { data, error } = await db()
      .from("blocked_periods")
      .update({ starts_at: range.start.toUTC().toISO(), ends_at: range.end.toUTC().toISO(), note })
      .eq("id", id)
      .select("*")
      .maybeSingle();
    if (error) fail("save the block", error);
    return data ? mapBlockRow(data) : null;
  },

  async delete(id) {
    // One row, by id.
    const { data, error } = await db().from("blocked_periods").delete().eq("id", id).select("id");
    if (error) fail("delete the block", error);
    return (data ?? []).length === 1;
  },

  async activeBookingsOverlapping(range, now) {
    const rows = await activeBookingsIn(range, now);
    return rows.map((row): OverlappingBooking => mapOverlappingBookingRow(row, (row.booking_acts ?? []).map((a) => a.act_id)));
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
    enquiries: supabaseEnquiryStore,
  });
  return service;
}

let blocks: BlockService | null = null;

export function blockService(): BlockService {
  blocks ??= createBlockService({
    store: supabaseBlockStore,
    loadZone: async () => (await supabaseAvailabilityData.loadConfig()).settings.timezone,
    // Blocked periods are read from the database on every availability
    // request; the cache only holds Google reads. Cleared anyway (section 20).
    afterChange: () => availabilityService().clearCache(),
  });
  return blocks;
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
