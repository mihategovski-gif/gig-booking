// The public booking summary (plan sections 8.1 and 9.1): what the status page
// and GET /api/bookings/[code] show to whoever has the code. Only the fields
// the plan lists: status, acts, start, end, event type, venue name, the email
// address used and the artist's message. Never the phone, address, guests or
// notes. Pure; lib/booking-status-data.ts reads the row.

import { DateTime } from "luxon";
import type { BookingStatus } from "./availability";
import { CODE_ALPHABET, CODE_LENGTH } from "./bookings";
import type { ActId } from "./types";

const CODE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** A booking code as typed or linked (Next.js has already decoded it): trimmed and upper-cased. null when it cannot be one. */
export function normaliseCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return CODE.test(code) ? code : null;
}

export interface PublicBookingRow {
  code: string;
  status: BookingStatus;
  actIds: ActId[];
  start: DateTime;
  end: DateTime;
  expiresAt: DateTime;
  eventType: string;
  venueName: string;
  email: string | null;
  artistMessage: string | null;
  locale: "mk" | "en";
  /** Who cancelled a cancelled booking (section 24); null otherwise. */
  cancelledBy: "artist" | "client" | null;
  /** The client withdrew it while it was a pending request (section 24). */
  withdrawn?: boolean;
}

export interface PublicBooking extends Omit<PublicBookingRow, "expiresAt"> {
  /** While pending: the latest time the artist will answer. null otherwise. */
  answerBy: DateTime | null;
}

/**
 * The summary as the client should see it now. A pending request whose hold
 * has lapsed is shown as expired even before the hourly job marks it, because
 * the time is already free again (plan section 6.2).
 */
export function publicBooking(row: PublicBookingRow, now: DateTime): PublicBooking {
  const lapsed = row.status === "pending" && row.expiresAt <= now;
  const status: BookingStatus = lapsed ? "expired" : row.status;
  const { expiresAt, ...rest } = row;
  return { ...rest, status, answerBy: status === "pending" ? expiresAt : null };
}

const iso = (dt: DateTime | null) => (dt ? dt.toUTC().toISO({ suppressMilliseconds: true }) : null);

/** GET /api/bookings/[code] response body. */
export function publicBookingJson(b: PublicBooking) {
  return {
    code: b.code,
    status: b.status,
    acts: b.actIds,
    start: iso(b.start),
    end: iso(b.end),
    eventType: b.eventType,
    venueName: b.venueName,
    email: b.email,
    artistMessage: b.artistMessage,
    answerBy: iso(b.answerBy),
  };
}
