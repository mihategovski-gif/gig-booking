// Google Calendar access (plan section 7) through a service account.
//
// Reads: free/busy for the blocking calendars, and the
// hand-made events on the Gigs calendar. Writes: the app's own events on the
// Gigs calendar only. Nothing read here may reach
// the browser; callers turn it into free start times.
//
// This module reads credentials from the environment but never prints them.
// It does not import "server-only" because the command-line scripts use it too;
// the Google variables are not NEXT_PUBLIC_, so Next.js never sends them to the browser.

import { auth, calendar as createCalendarClient, type calendar_v3 } from "@googleapis/calendar";
import { DateTime } from "luxon";
import type { Interval } from "./availability";

export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar";

/** Private extended property on every event the app creates (section 7.3). */
export const BOOKING_ID_PROPERTY = "bookingId";

export type CalendarErrorKind =
  /** The key or service account email is wrong, or the account is disabled. */
  | "auth"
  /** The calendar exists but is not shared with enough rights. */
  | "permission"
  /** The calendar is unknown to the service account: wrong ID, or not shared at all. */
  | "not_found"
  /** Gigs calendar not set in settings. */
  | "not_configured"
  /** Network failure, Google outage, rate limit, anything else. */
  | "other";

export class CalendarError extends Error {
  constructor(
    message: string,
    readonly kind: CalendarErrorKind,
    readonly calendarId?: string,
  ) {
    super(message);
    this.name = "CalendarError";
  }
}

/** What availability needs from Google. Tests pass a fake. */
export interface CalendarReader {
  /** Busy time ranges of the blocking calendars (free/busy query). */
  blockingBusy(calendarIds: string[], range: Interval): Promise<Interval[]>;
  /** Busy events on the Gigs calendar that the app did not create. */
  gigsHandMadeBusy(calendarId: string, range: Interval, zone: string): Promise<Interval[]>;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export function serviceAccountFromEnv(): { email: string; key: string } {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
  if (!email || !rawKey) {
    throw new CalendarError(
      "GOOGLE_SERVICE_ACCOUNT_EMAIL or GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is not set",
      "auth",
    );
  }
  // The key is often pasted with literal "\n" sequences (as in the JSON file).
  const key = rawKey.replace(/^"|"$/g, "").replace(/\\n/g, "\n");
  return { email, key };
}

let cachedApi: calendar_v3.Calendar | null = null;

/** A Calendar API client authenticated as the service account. */
export function calendarApi(): calendar_v3.Calendar {
  if (cachedApi) return cachedApi;
  const { email, key } = serviceAccountFromEnv();
  const jwt = new auth.JWT({ email, key, scopes: [CALENDAR_SCOPE] });
  cachedApi = createCalendarClient({ version: "v3", auth: jwt });
  return cachedApi;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

function errorStatus(error: unknown): number | undefined {
  const e = error as { status?: unknown; code?: unknown; response?: { status?: unknown } };
  for (const v of [e?.response?.status, e?.status, e?.code]) {
    if (typeof v === "number") return v;
    if (typeof v === "string" && /^\d{3}$/.test(v)) return Number(v);
  }
  return undefined;
}

/** Turns anything thrown by the Google client into a CalendarError without leaking secrets. */
export function toCalendarError(error: unknown, calendarId?: string): CalendarError {
  if (error instanceof CalendarError) return error;
  const status = errorStatus(error);
  const e = error as { message?: unknown; errors?: { reason?: unknown }[] };
  const reasons = Array.isArray(e?.errors) ? e.errors.map((r) => String(r?.reason ?? "")) : [];
  const text = [typeof e?.message === "string" ? e.message : String(error), ...reasons].join(" ");
  const where = calendarId ? ` (calendar ${calendarId})` : "";

  if (/invalid_grant|invalid_client|unauthorized_client|DECODER|PEM|private key|invalid jwt/i.test(text) || status === 401) {
    return new CalendarError(`Google rejected the service account credentials${where}`, "auth", calendarId);
  }
  if (status === 404) return new CalendarError(`Calendar not found${where}`, "not_found", calendarId);
  if (status === 403) {
    // 403 is also used for rate limits; those are temporary, not a sharing problem.
    if (/rate ?limit|quota|usageLimits/i.test(text)) {
      return new CalendarError(`Google Calendar rate limit${where}`, "other", calendarId);
    }
    return new CalendarError(`No permission${where}`, "permission", calendarId);
  }
  return new CalendarError(`Google Calendar request failed${where}${status ? `: HTTP ${status}` : ""}`, "other", calendarId);
}

// ---------------------------------------------------------------------------
// Pure helpers (tested without Google)
// ---------------------------------------------------------------------------

/** Free/busy response to busy intervals. Any per-calendar error fails the whole read. */
export function busyFromFreeBusy(
  response: calendar_v3.Schema$FreeBusyResponse,
  calendarIds: string[],
): Interval[] {
  const busy: Interval[] = [];
  for (const id of calendarIds) {
    const entry = response.calendars?.[id];
    if (!entry) throw new CalendarError(`Calendar missing from free/busy response (calendar ${id})`, "other", id);
    const err = entry.errors?.[0];
    if (err) {
      const kind: CalendarErrorKind = err.reason === "notFound" ? "not_found" : "other";
      throw new CalendarError(`Free/busy failed: ${err.reason ?? "unknown"} (calendar ${id})`, kind, id);
    }
    for (const period of entry.busy ?? []) {
      if (!period.start || !period.end) continue;
      const start = DateTime.fromISO(period.start, { zone: "utc" });
      const end = DateTime.fromISO(period.end, { zone: "utc" });
      if (start.isValid && end.isValid && end > start) busy.push({ start, end });
    }
  }
  return busy;
}

/**
 * Busy intervals from Gigs calendar events, ignoring every event the app
 * created (it carries the bookingId property; its booking already blocks in the
 * database), cancelled events and events marked Free. All-day events run from
 * local midnight to local midnight in the artist's timezone.
 */
export function busyFromGigsEvents(events: calendar_v3.Schema$Event[], zone: string): Interval[] {
  const busy: Interval[] = [];
  for (const event of events) {
    if (event.status === "cancelled") continue;
    if (event.transparency === "transparent") continue;
    if (event.extendedProperties?.private?.[BOOKING_ID_PROPERTY]) continue;

    const start = eventTime(event.start, zone);
    const end = eventTime(event.end, zone);
    if (start && end && end > start) busy.push({ start, end });
  }
  return busy;
}

/** An event's start or end as UTC; all-day dates are local midnight in `zone`. */
export function eventTime(t: calendar_v3.Schema$EventDateTime | undefined, zone: string): DateTime | null {
  if (!t) return null;
  if (t.dateTime) {
    const dt = DateTime.fromISO(t.dateTime, { setZone: true });
    return dt.isValid ? dt.toUTC() : null;
  }
  if (t.date) {
    const dt = DateTime.fromISO(t.date, { zone });
    return dt.isValid ? dt.startOf("day").toUTC() : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Google implementation
// ---------------------------------------------------------------------------

export function googleCalendarReader(api: calendar_v3.Calendar = calendarApi()): CalendarReader {
  return {
    async blockingBusy(calendarIds, range) {
      if (calendarIds.length === 0) return [];
      let data: calendar_v3.Schema$FreeBusyResponse;
      try {
        const res = await api.freebusy.query({
          requestBody: {
            timeMin: range.start.toUTC().toISO()!,
            timeMax: range.end.toUTC().toISO()!,
            timeZone: "UTC",
            items: calendarIds.map((id) => ({ id })),
          },
        });
        data = res.data;
      } catch (error) {
        throw toCalendarError(error);
      }
      return busyFromFreeBusy(data, calendarIds);
    },

    async gigsHandMadeBusy(calendarId, range, zone) {
      const events: calendar_v3.Schema$Event[] = [];
      let pageToken: string | undefined;
      try {
        do {
          const res = await api.events.list({
            calendarId,
            timeMin: range.start.toUTC().toISO()!,
            timeMax: range.end.toUTC().toISO()!,
            singleEvents: true,
            showDeleted: false,
            maxResults: 2500,
            pageToken,
            fields: "nextPageToken,items(status,transparency,start,end,extendedProperties/private)",
          });
          events.push(...(res.data.items ?? []));
          pageToken = res.data.nextPageToken ?? undefined;
        } while (pageToken);
      } catch (error) {
        throw toCalendarError(error, calendarId);
      }
      return busyFromGigsEvents(events, zone);
    },
  };
}

// ---------------------------------------------------------------------------
// Writing to the Gigs calendar (section 7.3). Only ever called with the Gigs
// calendar ID from settings; calendar:set refuses a Gigs calendar that is also
// a blocking calendar.
// ---------------------------------------------------------------------------

export interface BookingEventInput {
  bookingId: string;
  /** false: tentative, title starts with "PENDING · ". true: confirmed. */
  confirmed: boolean;
  /** Title after the PENDING prefix, e.g. "Диџеј + Пијано · Свадба". */
  title: string;
  start: DateTime;
  end: DateTime;
  /** Artist's timezone, so Google shows the event at the right local time. */
  zone: string;
  location: string;
  description: string;
}

export const PENDING_TITLE_PREFIX = "PENDING · ";

/** The Google event body for a booking (pure). */
export function bookingEventResource(input: BookingEventInput): calendar_v3.Schema$Event {
  return {
    summary: `${input.confirmed ? "" : PENDING_TITLE_PREFIX}${input.title}`,
    status: input.confirmed ? "confirmed" : "tentative",
    transparency: "opaque",
    start: { dateTime: input.start.setZone(input.zone).toISO({ suppressMilliseconds: true })!, timeZone: input.zone },
    end: { dateTime: input.end.setZone(input.zone).toISO({ suppressMilliseconds: true })!, timeZone: input.zone },
    location: input.location,
    description: input.description,
    extendedProperties: { private: { [BOOKING_ID_PROPERTY]: input.bookingId } },
  };
}

export interface CalendarWriter {
  /** Creates the event and returns its Google event id. */
  createBookingEvent(calendarId: string, input: BookingEventInput): Promise<string>;
  /**
   * Rewrites an existing event from the booking (status, title, times, text).
   * Throws CalendarError "not_found" when the event no longer exists.
   */
  updateBookingEvent(calendarId: string, eventId: string, input: BookingEventInput): Promise<void>;
  /** Deletes an event. An event that is already gone counts as deleted. */
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
}

/** An event the app created on the Gigs calendar, as Google has it now. */
export interface AppEvent {
  id: string;
  bookingId: string;
  /** "confirmed", "tentative", or "cancelled" (deleted in Google). */
  status: string;
  start: DateTime | null;
  end: DateTime | null;
}

/** Reads the app's own events on the Gigs calendar (hourly job, section 12 task 3). */
export interface GigsEventLister {
  /** Every event carrying a bookingId property in `range`, deleted ones included (status "cancelled"). */
  listAppEvents(calendarId: string, range: Interval, zone: string): Promise<AppEvent[]>;
}

/** Google events to AppEvents; events without the bookingId property (hand-made) are left out. Pure. */
export function appEventsFrom(events: calendar_v3.Schema$Event[], zone: string): AppEvent[] {
  const out: AppEvent[] = [];
  for (const e of events) {
    const bookingId = e.extendedProperties?.private?.[BOOKING_ID_PROPERTY];
    if (!bookingId || !e.id) continue;
    out.push({ id: e.id, bookingId, status: e.status ?? "confirmed", start: eventTime(e.start, zone), end: eventTime(e.end, zone) });
  }
  return out;
}

export function googleGigsEventLister(api: calendar_v3.Calendar = calendarApi()): GigsEventLister {
  return {
    async listAppEvents(calendarId, range, zone) {
      const events: calendar_v3.Schema$Event[] = [];
      let pageToken: string | undefined;
      try {
        do {
          const res = await api.events.list({
            calendarId,
            timeMin: range.start.toUTC().toISO()!,
            timeMax: range.end.toUTC().toISO()!,
            singleEvents: true,
            showDeleted: true,
            maxResults: 2500,
            pageToken,
            fields: "nextPageToken,items(id,status,start,end,extendedProperties/private)",
          });
          events.push(...(res.data.items ?? []));
          pageToken = res.data.nextPageToken ?? undefined;
        } while (pageToken);
      } catch (error) {
        throw toCalendarError(error, calendarId);
      }
      return appEventsFrom(events, zone);
    },
  };
}

export function googleCalendarWriter(api: calendar_v3.Calendar = calendarApi()): CalendarWriter {
  return {
    async createBookingEvent(calendarId, input) {
      try {
        const res = await api.events.insert({
          calendarId,
          requestBody: bookingEventResource(input),
          sendUpdates: "none",
          fields: "id",
        });
        if (!res.data.id) throw new CalendarError("Google returned no event id", "other", calendarId);
        return res.data.id;
      } catch (error) {
        throw toCalendarError(error, calendarId);
      }
    },

    async updateBookingEvent(calendarId, eventId, input) {
      try {
        // Patch with every field the app owns. An event deleted in Google stays
        // readable as "cancelled" for a while; setting its status brings it back.
        await api.events.patch({
          calendarId,
          eventId,
          requestBody: bookingEventResource(input),
          sendUpdates: "none",
          fields: "id",
        });
      } catch (error) {
        const status = errorStatus(error);
        if (status === 404 || status === 410) {
          throw new CalendarError(`Event not found (calendar ${calendarId})`, "not_found", calendarId);
        }
        throw toCalendarError(error, calendarId);
      }
    },

    async deleteEvent(calendarId, eventId) {
      try {
        await api.events.delete({ calendarId, eventId, sendUpdates: "none" });
      } catch (error) {
        const status = errorStatus(error);
        if (status === 404 || status === 410) return; // already deleted
        throw toCalendarError(error, calendarId);
      }
    },
  };
}
