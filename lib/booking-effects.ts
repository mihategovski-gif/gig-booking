// Side effects of booking changes, shared by booking creation (bookings.ts) and
// the admin actions (admin-bookings.ts): writing the booking's event on the
// Gigs calendar, deleting it, and sending emails.
//
// None of these may fail the booking change itself (plan sections 7.4 and 8.1):
// a failed calendar write sets calendar_sync_failed for the scheduled job to
// retry, a failed email is logged. Log lines never contain personal data.

import type { AvailabilityConfig } from "./availability-service";
import type { StoredBookingDetails } from "./bookings";
import { toCalendarError, type CalendarWriter } from "./calendar";
import { describeEmailFailure, sendToAdmins, type EmailSender } from "./email";
import { adminBookingUrl, bookingFormatter, requestExpiredEmail, type EmailContent, type TemplateContext } from "./email-templates";

export interface EffectsStore {
  getBookings(ids: string[]): Promise<StoredBookingDetails[]>;
  /** Saves the Google event id (null after the event was deleted) and clears the sync-failed flag and any calendar mismatch. */
  setCalendarEvent(id: string, eventId: string | null): Promise<void>;
  /** Marks a calendar write as failed, for the scheduled job to retry (section 7.4). */
  markCalendarSyncFailed(id: string): Promise<void>;
}

export interface BookingEffectsDeps {
  store: EffectsStore;
  calendar: CalendarWriter;
  sendEmail: EmailSender;
  /** Public base URL, no trailing slash. */
  appUrl: string;
  log: (line: string) => void;
}

export function createBookingEffects(deps: BookingEffectsDeps) {
  const { store, calendar, log } = deps;

  function templateContext(config: AvailabilityConfig): TemplateContext {
    return {
      appUrl: deps.appUrl,
      zone: config.settings.timezone,
      acts: config.acts,
      contact: { email: config.settings.contactEmail, phone: config.settings.contactPhone },
    };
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

  async function flagFailed(b: StoredBookingDetails, what: string, error: unknown, gigsId: string | undefined) {
    log(`booking ${b.code}: calendar event not ${what} (${gigsId ? toCalendarError(error).kind : "not_configured"})`);
    await store.markCalendarSyncFailed(b.id).catch(() => log(`booking ${b.code}: could not flag calendar sync`));
  }

  /**
   * Makes the Gigs calendar event match the booking: tentative with "PENDING · "
   * while pending, confirmed once accepted (section 7.3). Updates the existing
   * event, or creates one when there is none or it was deleted in Google.
   * Returns whether the calendar now matches.
   */
  async function writeEvent(b: StoredBookingDetails, config: AvailabilityConfig, confirmed: boolean): Promise<boolean> {
    const gigsId = config.settings.gigsCalendarId?.trim();
    try {
      if (!gigsId) throw new Error("Gigs calendar not set");
      const input = {
        bookingId: b.id,
        confirmed,
        start: b.start,
        end: b.end,
        zone: config.settings.timezone,
        ...eventText(b, config),
      };
      let eventId = b.googleEventId;
      if (eventId) {
        try {
          await calendar.updateBookingEvent(gigsId, eventId, input);
        } catch (error) {
          if (toCalendarError(error).kind !== "not_found") throw error;
          eventId = null; // deleted in Google: create it again
        }
      }
      eventId ??= await calendar.createBookingEvent(gigsId, input);
      await store.setCalendarEvent(b.id, eventId);
      return true;
    } catch (error) {
      await flagFailed(b, b.googleEventId ? "updated" : "created", error, gigsId);
      return false;
    }
  }

  /** Deletes the booking's Gigs calendar event, if it has one (declined, cancelled, expired). */
  async function removeEvent(b: StoredBookingDetails, config: AvailabilityConfig): Promise<boolean> {
    if (!b.googleEventId) return true;
    const gigsId = config.settings.gigsCalendarId?.trim();
    try {
      if (!gigsId) throw new Error("Gigs calendar not set");
      await calendar.deleteEvent(gigsId, b.googleEventId);
      await store.setCalendarEvent(b.id, null);
      return true;
    } catch (error) {
      await flagFailed(b, "deleted", error, gigsId);
      return false;
    }
  }

  /** Sends one email; skipped when there is no address (manual gigs may have none). */
  async function email(purpose: string, to: string | null, content: EmailContent, key: string): Promise<void> {
    if (!to) return;
    try {
      await deps.sendEmail({ to, ...content, idempotencyKey: key });
    } catch (error) {
      log(describeEmailFailure(purpose, error));
    }
  }

  /** Sends the artist's notification to every admin address (plan section 8.2); none when the list is empty. */
  async function emailAdmins(purpose: string, admins: readonly string[], content: EmailContent, key: string): Promise<void> {
    await sendToAdmins(deps.sendEmail, admins, content, key, purpose, log);
  }

  /** A hold that lapsed: delete its event, tell the client (section 5). */
  async function afterExpiry(b: StoredBookingDetails, config: AvailabilityConfig): Promise<void> {
    await Promise.all([
      email("client: request expired", b.email, requestExpiredEmail(b, templateContext(config)), `booking-${b.id}-expired`),
      removeEvent(b, config),
    ]);
  }

  /** Finishes holds the database just marked expired. Never throws. */
  async function handleExpired(ids: string[], config: AvailabilityConfig): Promise<void> {
    if (ids.length === 0) return;
    try {
      const expired = await store.getBookings(ids);
      await Promise.all(expired.map((b) => afterExpiry(b, config)));
    } catch {
      log(`bookings: could not finish ${ids.length} lapsed hold(s) (calendar event, email)`);
    }
  }

  return { templateContext, eventText, writeEvent, removeEvent, email, emailAdmins, afterExpiry, handleExpired };
}

export type BookingEffects = ReturnType<typeof createBookingEffects>;
