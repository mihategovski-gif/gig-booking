// Real dependencies of the booking service: Supabase (secret key) for the
// database, Google for the Gigs calendar, Resend for email.
import "server-only";
import { notificationEmail } from "./admin-auth";
import { availabilityService, supabaseAvailabilityData } from "./availability-data";
import { createBookingService, type BookingService, type BookingStore } from "./bookings";
import { googleCalendarWriter } from "./calendar";
import { db } from "./db";
import { createBookingRequestArgs, mapBookingDetailsRow, parseInsertResult } from "./db-mappers";
import { sendEmail } from "./email";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

export const supabaseBookingStore: BookingStore = {
  async insertRequest(row) {
    const { data, error } = await db().rpc("create_booking_request", createBookingRequestArgs(row));
    if (error) fail("insert the booking", error);
    return parseInsertResult(data);
  },

  async getBookings(ids) {
    if (ids.length === 0) return [];
    const { data, error } = await db()
      .from("bookings")
      .select(
        "id, code, locale, starts_at, ends_at, expires_at, event_type, venue_name, venue_address, " +
          "client_name, email, phone, guests, notes, google_event_id, booking_acts(act_id)",
      )
      .in("id", ids);
    if (error) fail("read bookings", error);
    return ((data ?? []) as unknown as Record<string, unknown>[]).map((row) =>
      mapBookingDetailsRow(row, ((row.booking_acts as { act_id: string }[] | null) ?? []).map((a) => a.act_id)),
    );
  },

  async setCalendarEvent(id, eventId) {
    const { error } = await db().from("bookings").update({ google_event_id: eventId, calendar_sync_failed: false, calendar_mismatch: null }).eq("id", id);
    if (error) fail("save the calendar event id", error);
  },

  async markCalendarSyncFailed(id) {
    const { error } = await db().from("bookings").update({ calendar_sync_failed: true }).eq("id", id);
    if (error) fail("flag the calendar sync", error);
  },

  async findRecentDuplicate({ email, startsAt, endsAt, createdAfter }) {
    const { data, error } = await db()
      .from("bookings")
      .select("code, email, created_at")
      .eq("status", "pending")
      .eq("starts_at", startsAt.toUTC().toISO()!)
      .eq("ends_at", endsAt.toUTC().toISO()!)
      .gt("created_at", createdAfter.toUTC().toISO()!)
      .order("created_at");
    if (error) fail("look for a repeated request", error);
    const match = (data ?? []).find((row) => String(row.email ?? "").toLowerCase() === email.toLowerCase());
    return match ? String(match.code) : null;
  },
};

let service: BookingService | null = null;

export function bookingService(): BookingService {
  service ??= createBookingService({
    availability: availabilityService(),
    loadConfig: () => supabaseAvailabilityData.loadConfig(),
    store: supabaseBookingStore,
    calendar: googleCalendarWriter(),
    sendEmail: (message) => sendEmail(message),
    appUrl: (process.env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, ""),
    adminEmail: notificationEmail(process.env.ADMIN_EMAIL),
  });
  return service;
}
