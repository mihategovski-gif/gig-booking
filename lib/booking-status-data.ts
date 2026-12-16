// Reads one booking by its code for the public status page and
// GET /api/bookings/[code]. Selects only the columns the summary shows.
import "server-only";
import { DateTime } from "luxon";
import type { BookingStatus } from "./availability";
import type { PublicBookingRow } from "./booking-status";
import { db } from "./db";

const ts = (v: unknown) => DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true }).toUTC();

/** The booking with this (already normalised) code, or null. Throws when the database cannot be read. */
export async function loadPublicBooking(code: string): Promise<PublicBookingRow | null> {
  const { data, error } = await db()
    .from("bookings")
    .select("code, status, starts_at, ends_at, expires_at, event_type, venue_name, email, artist_message, locale, cancelled_by, booking_acts(act_id), booking_changes(kind)")
    .eq("code", code)
    .maybeSingle();
  if (error) throw new Error(`Could not read the booking: ${error.message}`);
  if (!data) return null;
  const row = data as unknown as Record<string, unknown> & {
    booking_acts: { act_id: string }[] | null;
    booking_changes: { kind: string }[] | null;
  };
  return {
    code: String(row.code),
    status: String(row.status) as BookingStatus,
    actIds: (row.booking_acts ?? []).map((a) => a.act_id),
    start: ts(row.starts_at),
    end: ts(row.ends_at),
    expiresAt: ts(row.expires_at),
    eventType: String(row.event_type),
    venueName: String(row.venue_name),
    email: row.email == null ? null : String(row.email),
    artistMessage: row.artist_message == null ? null : String(row.artist_message),
    locale: row.locale === "en" ? "en" : "mk",
    cancelledBy: row.cancelled_by === "client" ? "client" : row.cancelled_by === "artist" ? "artist" : null,
    withdrawn: (row.booking_changes ?? []).some((c) => c.kind === "withdraw"),
  };
}
