// Helpers for removing a test booking and its Gigs calendar event. Used by
// `npm run booking:delete` and by the end-to-end test that books a real slot.
//
// Deletes exactly one booking, chosen by its code, through the Supabase secret
// key (the same access the site has). Never bulk-deletes. On Google it only
// touches the Gigs calendar, and only events whose private bookingId property
// is that booking's id. It refuses to run if the Gigs calendar is also a
// blocking calendar. Prints no personal data.
import "../db/env";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { BOOKING_ID_PROPERTY, calendarApi, toCalendarError } from "../../lib/calendar";

let client: SupabaseClient | null = null;

export function adminDb(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY is missing in .env.local.");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

export async function gigsCalendarId(): Promise<string> {
  const { data, error } = await adminDb().from("settings").select("gigs_calendar_id, blocking_calendar_ids").eq("id", true).single();
  if (error || !data) throw new Error(`Could not read settings: ${error?.message ?? "no row"}`);
  const gigs = String(data.gigs_calendar_id ?? "").trim();
  if (!gigs) throw new Error("The Gigs calendar is not set in settings.");
  if ((data.blocking_calendar_ids as string[]).map((s) => s.trim()).includes(gigs)) {
    throw new Error("The Gigs calendar is also a blocking calendar. Refusing to touch it.");
  }
  return gigs;
}

export interface BookingRecord {
  id: string;
  code: string;
  status: string;
  source: string;
  starts_at: string;
  ends_at: string;
  google_event_id: string | null;
  calendar_sync_failed: boolean;
}

export async function findBooking(code: string): Promise<BookingRecord | null> {
  const { data, error } = await adminDb()
    .from("bookings")
    .select("id, code, status, source, starts_at, ends_at, google_event_id, calendar_sync_failed")
    .eq("code", code)
    .maybeSingle();
  if (error) throw new Error(`Could not read the booking: ${error.message}`);
  return (data as BookingRecord | null) ?? null;
}

/** Ids of the Gigs calendar events the app created for this booking (normally one). */
export async function appEventsFor(bookingId: string, calendarId: string): Promise<string[]> {
  try {
    const res = await calendarApi().events.list({
      calendarId,
      privateExtendedProperty: [`${BOOKING_ID_PROPERTY}=${bookingId}`],
      showDeleted: false,
      maxResults: 50,
      fields: "items(id,status,extendedProperties/private)",
    });
    return (res.data.items ?? [])
      .filter((e) => e.status !== "cancelled" && e.extendedProperties?.private?.[BOOKING_ID_PROPERTY] === bookingId)
      .map((e) => e.id!)
      .filter(Boolean);
  } catch (error) {
    throw new Error(`Could not read the Gigs calendar (${toCalendarError(error, calendarId).kind}).`);
  }
}

export interface DeleteResult {
  found: boolean;
  status?: string;
  startsAt?: string;
  eventsDeleted: number;
}

/** Deletes the booking with this code and its app-created Gigs calendar events. */
export async function deleteBookingByCode(code: string): Promise<DeleteResult> {
  if (!/^[A-Z0-9]{6,32}$/.test(code)) throw new Error(`Not a booking code: ${code}`);
  const booking = await findBooking(code);
  if (!booking) return { found: false, eventsDeleted: 0 };

  const calendarId = await gigsCalendarId();
  const events = new Set(await appEventsFor(booking.id, calendarId));
  let eventsDeleted = 0;
  for (const eventId of events) {
    try {
      await calendarApi().events.delete({ calendarId, eventId, sendUpdates: "none" });
      eventsDeleted++;
    } catch (error) {
      const kind = toCalendarError(error, calendarId).kind;
      if (kind !== "not_found") throw new Error(`Could not delete the calendar event (${kind}). The booking was kept.`);
    }
  }

  // booking_acts rows go with it (on delete cascade).
  const { error } = await adminDb().from("bookings").delete().eq("id", booking.id);
  if (error) throw new Error(`Could not delete the booking: ${error.message}`);
  return { found: true, status: booking.status, startsAt: booking.starts_at, eventsDeleted };
}
