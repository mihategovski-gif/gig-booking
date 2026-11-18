// Booking requests from the website (plan sections 5 and 8.1, milestone 5).
//
// createRequest():
//   3. recompute availability for the start with fresh calendar data,
//   4. insert the booking and its acts in one transaction (the database
//      function create_booking_request, which also expires lapsed holds),
//   5. map an overlap to "duplicate" or "slot taken",
//   6. create the tentative Gigs calendar event and send both emails. Failures
//      here are logged and never fail the request.
// Steps 1 and 2 (honeypot, rate limit) are in bookings-api.ts.
//
// Every dependency is injected so tests can use a real test database with a
// fake calendar and a fake mailbox.

import { randomInt } from "node:crypto";
import { DateTime } from "luxon";
import { blockRangeFor, buffersFor, type Interval } from "./availability";
import type { AvailabilityConfig, AvailabilityService } from "./availability-service";
import type { BookingRequest } from "./booking-request";
import { toCalendarError, type CalendarWriter } from "./calendar";
import { describeEmailFailure, type EmailSender } from "./email";
import {
  adminBookingUrl,
  bookingFormatter,
  newRequestArtistEmail,
  requestExpiredEmail,
  requestReceivedEmail,
  type BookingSummary,
  type Locale,
  type TemplateContext,
} from "./email-templates";
import type { ActId } from "./types";

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** No 0/O, 1/I/L: easy to read out on the phone. 31 characters. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 10;

/** A booking code from a cryptographic random source (uniform over the alphabet). */
export function generateBookingCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** A hold never lasts past this many hours before the gig (fixed rule, plan section 4). */
export const HOLD_CUTOFF_HOURS = 24;

/** expires_at = min(now + pending expiry, start - 24 h) (edge case 2). */
export function holdExpiresAt(now: DateTime, start: DateTime, pendingExpiryHours: number): DateTime {
  const byExpiry = now.plus({ hours: pendingExpiryHours });
  const byCutoff = start.minus({ hours: HOLD_CUTOFF_HOURS });
  return (byExpiry < byCutoff ? byExpiry : byCutoff).toUTC();
}

export const statusPath = (locale: Locale, code: string) => `/${locale}/booking/${code}`;

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export interface NewBookingRow {
  code: string;
  startsAt: DateTime;
  endsAt: DateTime;
  blockRange: Interval;
  expiresAt: DateTime;
  clientName: string;
  email: string;
  phone: string;
  eventType: string;
  venueName: string;
  venueAddress: string;
  guests: number | null;
  notes: string | null;
  locale: Locale;
  actIds: ActId[];
}

export type InsertResult =
  | { result: "created"; id: string; code: string; expired: string[] }
  | { result: "duplicate"; id: string; code: string; expired: string[] }
  | { result: "slot_taken"; expired: string[] }
  | { result: "code_taken"; expired: string[] };

/** A stored booking, with what emails and calendar events need. */
export interface StoredBookingDetails extends BookingSummary {
  id: string;
  googleEventId: string | null;
}

/** Database access for booking creation. Supabase in the app, a test database in tests. */
export interface BookingStore {
  /** Calls create_booking_request (migration 0003): one transaction. */
  insertRequest(row: NewBookingRow): Promise<InsertResult>;
  getBookings(ids: string[]): Promise<StoredBookingDetails[]>;
  /** Saves the Google event id (null after the event was deleted) and clears the sync-failed flag. */
  setCalendarEvent(id: string, eventId: string | null): Promise<void>;
  /** Marks a calendar write as failed, for the scheduled job to retry (section 7.4). */
  markCalendarSyncFailed(id: string): Promise<void>;
  /**
   * A pending booking with this email (any case), start and end, created after
   * `createdAfter` (edge case 8). Returns its code, or null.
   */
  findRecentDuplicate(input: { email: string; startsAt: DateTime; endsAt: DateTime; createdAfter: DateTime }): Promise<string | null>;
}

/** An identical request this recent counts as the same request sent twice (edge case 8). */
export const DUPLICATE_WINDOW_MINUTES = 2;

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export type CreateBookingResult =
  | { kind: "created" | "duplicate"; code: string; statusUrl: string }
  | { kind: "slot_taken" };

export interface BookingServiceDeps {
  availability: Pick<AvailabilityService, "dateSlots">;
  loadConfig(): Promise<AvailabilityConfig>;
  store: BookingStore;
  calendar: CalendarWriter;
  sendEmail: EmailSender;
  /** Public base URL, no trailing slash. */
  appUrl: string;
  /** Receives the artist's notifications; null skips them. */
  adminEmail: string | null;
  now?: () => DateTime;
  newCode?: () => string;
  /** Server log. Never given personal data. */
  log?: (line: string) => void;
}

const MAX_CODE_ATTEMPTS = 3;

export function createBookingService(deps: BookingServiceDeps) {
  const now = deps.now ?? (() => DateTime.utc());
  const newCode = deps.newCode ?? generateBookingCode;
  const log = deps.log ?? ((line: string) => console.error(line));

  /**
   * Whether `start` is still offered, from fresh calendar data. A gig belongs
   * to the date it starts on in the artist's timezone, or to the day before
   * when it starts after midnight inside a window that runs past midnight.
   */
  async function isStillFree(req: BookingRequest, start: DateTime, zone: string): Promise<boolean> {
    const day = start.setZone(zone).startOf("day");
    for (const date of [day, day.minus({ days: 1 })]) {
      const { slots } = await deps.availability.dateSlots(
        { date: date.toISODate()!, hours: req.hours, acts: req.acts },
        { fresh: true },
      );
      if (slots.some((s) => DateTime.fromISO(s.start).toMillis() === start.toMillis())) return true;
    }
    return false;
  }

  function templateContext(config: AvailabilityConfig): TemplateContext {
    return { appUrl: deps.appUrl, zone: config.settings.timezone, acts: config.acts };
  }

  /** Title and description of the Gigs calendar event, in Macedonian (the artist's language). */
  function eventText(b: StoredBookingDetails, config: AvailabilityConfig) {
    const f = bookingFormatter("mk", { zone: config.settings.timezone, acts: config.acts });
    const lines = [
      `${f.t("CalendarEvent.code")}: ${b.code}`,
      `${f.t("CalendarEvent.clientName")}: ${b.clientName}`,
      `${f.t("CalendarEvent.phone")}: ${b.phone ?? "–"}`,
    ];
    if (b.guests != null) lines.push(`${f.t("CalendarEvent.guests")}: ${b.guests}`);
    if (b.notes) lines.push(`${f.t("CalendarEvent.notes")}:\n${b.notes}`);
    lines.push("", `${f.t("CalendarEvent.admin")}: ${adminBookingUrl(deps.appUrl, b.code)}`);
    return {
      title: `${f.acts(b.actIds)} · ${b.eventType}`,
      location: [b.venueName, b.venueAddress].filter(Boolean).join(", "),
      description: lines.join("\n"),
    };
  }

  async function createPendingEvent(b: StoredBookingDetails, config: AvailabilityConfig): Promise<void> {
    const gigsId = config.settings.gigsCalendarId?.trim();
    try {
      if (!gigsId) throw new Error("Gigs calendar not set");
      const eventId = await deps.calendar.createBookingEvent(gigsId, {
        bookingId: b.id,
        confirmed: false,
        start: b.start,
        end: b.end,
        zone: config.settings.timezone,
        ...eventText(b, config),
      });
      await deps.store.setCalendarEvent(b.id, eventId);
    } catch (error) {
      log(`booking ${b.code}: calendar event not created (${gigsId ? toCalendarError(error).kind : "not_configured"})`);
      await deps.store.markCalendarSyncFailed(b.id).catch(() => log(`booking ${b.code}: could not flag calendar sync`));
    }
  }

  async function email(purpose: string, to: string | null, content: { subject: string; text: string; html: string }, key: string) {
    if (!to) return;
    try {
      await deps.sendEmail({ to, ...content, idempotencyKey: key });
    } catch (error) {
      log(describeEmailFailure(purpose, error));
    }
  }

  /** Side effects of a hold that booking creation found lapsed: delete its event, tell the client. */
  async function afterExpiry(b: StoredBookingDetails, config: AvailabilityConfig): Promise<void> {
    const gigsId = config.settings.gigsCalendarId?.trim();
    const work: Promise<void>[] = [
      email("client: request expired", b.email, requestExpiredEmail(b, templateContext(config)), `booking-${b.id}-expired`),
    ];
    if (b.googleEventId) {
      work.push(
        (async () => {
          try {
            if (!gigsId) throw new Error("Gigs calendar not set");
            await deps.calendar.deleteEvent(gigsId, b.googleEventId!);
            await deps.store.setCalendarEvent(b.id, null);
          } catch (error) {
            log(`booking ${b.code}: calendar event not deleted after expiry (${gigsId ? toCalendarError(error).kind : "not_configured"})`);
            await deps.store.markCalendarSyncFailed(b.id).catch(() => log(`booking ${b.code}: could not flag calendar sync`));
          }
        })(),
      );
    }
    await Promise.all(work);
  }

  async function handleExpired(ids: string[], config: AvailabilityConfig): Promise<void> {
    if (ids.length === 0) return;
    try {
      const expired = await deps.store.getBookings(ids);
      await Promise.all(expired.map((b) => afterExpiry(b, config)));
    } catch {
      log(`bookings: could not finish ${ids.length} lapsed hold(s) (calendar event, email)`);
    }
  }

  return {
    /**
     * Creates a pending booking from a validated request. Throws
     * AvailabilityInputError for acts or lengths the settings do not allow, and
     * any other error when the calendar or database cannot be read.
     */
    async createRequest(req: BookingRequest): Promise<CreateBookingResult> {
      const config = await deps.loadConfig();
      const zone = config.settings.timezone;
      const start = DateTime.fromISO(req.start, { zone: "utc" });
      const end = start.plus({ minutes: Math.round(req.hours * 60) });

      // 3. Fresh availability (bypasses the 60-second cache; edge case 9).
      const at = now();
      if (!(await isStillFree(req, start, zone))) {
        // The same request sent again: its first copy is what makes the time look taken.
        const code = await deps.store.findRecentDuplicate({
          email: req.email,
          startsAt: start,
          endsAt: end,
          createdAfter: at.minus({ minutes: DUPLICATE_WINDOW_MINUTES }),
        });
        return code ? { kind: "duplicate", code, statusUrl: statusPath(req.locale, code) } : { kind: "slot_taken" };
      }

      // 4. One transaction in the database.
      const row: Omit<NewBookingRow, "code"> = {
        startsAt: start,
        endsAt: end,
        blockRange: blockRangeFor({ start, end }, buffersFor(req.acts, config.acts)),
        expiresAt: holdExpiresAt(at, start, config.settings.pendingExpiryHours),
        clientName: req.clientName,
        email: req.email,
        phone: req.phone,
        eventType: req.eventType,
        venueName: req.venueName,
        venueAddress: req.venueAddress,
        guests: req.guests ?? null,
        notes: req.notes?.trim() ? req.notes : null,
        locale: req.locale,
        actIds: req.acts,
      };

      let attempt: InsertResult = await deps.store.insertRequest({ ...row, code: newCode() });
      for (let i = 1; attempt.result === "code_taken" && i < MAX_CODE_ATTEMPTS; i++) {
        attempt = await deps.store.insertRequest({ ...row, code: newCode() });
      }
      const inserted = attempt;
      if (inserted.result === "code_taken") throw new Error("Could not find an unused booking code");

      const expiredWork = handleExpired(inserted.expired, config);

      // 5. Overlap: the same request sent twice, or someone else was faster.
      if (inserted.result === "slot_taken") {
        await expiredWork;
        return { kind: "slot_taken" };
      }
      if (inserted.result === "duplicate") {
        await expiredWork;
        return { kind: "duplicate", code: inserted.code, statusUrl: statusPath(req.locale, inserted.code) };
      }

      // 6. Calendar event and emails. Awaited (serverless hosts may stop work
      //    after the response), but their failures never fail the request.
      const booking: StoredBookingDetails = {
        id: inserted.id,
        code: inserted.code,
        googleEventId: null,
        locale: req.locale,
        actIds: req.acts,
        start,
        end,
        eventType: row.eventType,
        venueName: row.venueName,
        venueAddress: row.venueAddress,
        clientName: row.clientName,
        email: row.email,
        phone: row.phone,
        guests: row.guests,
        notes: row.notes,
        expiresAt: row.expiresAt,
      };
      const ctx = templateContext(config);
      await Promise.all([
        createPendingEvent(booking, config),
        email("artist: new request", deps.adminEmail, newRequestArtistEmail(booking, ctx), `booking-${booking.id}-artist-new`),
        email("client: request received", booking.email, requestReceivedEmail(booking, ctx), `booking-${booking.id}-client-received`),
        expiredWork,
      ]);

      return { kind: "created", code: booking.code, statusUrl: statusPath(req.locale, booking.code) };
    },
  };
}

export type BookingService = ReturnType<typeof createBookingService>;
