// Admin actions on bookings (plan sections 5, 7.3, 8.2 and 19): accept,
// decline, cancel, change time, add a manual gig. Every dependency is injected
// so the integration tests can use the test database, a fake calendar and a
// fake mailbox.
//
// The booking change comes first and is the only thing that can fail the
// action. The Gigs calendar write and the client email follow; their failures
// are logged and flagged (calendar_sync_failed), never reported as a failure.

import { DateTime } from "luxon";
import { blockRangeFor, buffersFor, type BookingStatus, type Interval } from "./availability";
import type { AvailabilityConfig, AvailabilityService } from "./availability-service";
import { createBookingEffects, type EffectsStore } from "./booking-effects";
import { generateBookingCode, type StoredBookingDetails } from "./bookings";
import { CalendarError, type CalendarWriter } from "./calendar";
import type { EmailSender } from "./email";
import type { EnquiryStore } from "./enquiries";
import {
  bookingAcceptedEmail,
  bookingCancelledEmail,
  bookingDeclinedEmail,
  manualGigConfirmationEmail,
  timeChangedEmail,
  type Locale,
} from "./email-templates";
import type { ActId } from "./types";

export type BookingSource = "web" | "manual";

/**
 * What the hourly job found wrong with the booking's Gigs calendar event
 * (plan sections 7.4 and 12, task 3). The site never copies changes made in
 * Google back to the booking; it only shows them in admin.
 * - missing: the event was deleted in Google,
 * - moved:   its start or end was changed in Google (eventStart/eventEnd),
 * - extra:   an event the booking should not have (a second copy, or one
 *            left for a declined, expired or cancelled request).
 */
export interface CalendarMismatch {
  kind: "missing" | "moved" | "extra";
  detectedAt: DateTime;
  eventStart: DateTime | null;
  eventEnd: DateTime | null;
}

/**
 * One entry of a booking's history (booking_changes, migration 0012): a
 * cancel, a withdrawn request or a time change, by the artist or the client.
 */
export interface BookingChange {
  actor: "artist" | "client";
  kind: "cancel" | "withdraw" | "reschedule";
  oldStart: DateTime;
  /** Time changes only. */
  newStart: DateTime | null;
  /** The client's reason, when they gave one. */
  reason: string | null;
  createdAt: DateTime;
}

/** A booking with everything admin shows. */
export interface AdminBooking extends StoredBookingDetails {
  status: BookingStatus;
  source: BookingSource;
  blockRange: Interval;
  createdAt: DateTime;
  decidedAt: DateTime | null;
  artistMessage: string | null;
  calendarSyncFailed: boolean;
  calendarMismatch: CalendarMismatch | null;
  /** Cancelled bookings: who cancelled (section 24). */
  cancelledBy: "artist" | "client" | null;
  /** The client's reason when they cancelled online. */
  cancelReason: string | null;
  /** History, oldest first. */
  changes: BookingChange[];
}

export type ChangeTimeDbResult =
  | { result: "changed"; oldStart: DateTime; oldEnd: DateTime; expired: string[] }
  | { result: "slot_taken"; clashCode: string | null; expired: string[] }
  | { result: "not_accepted"; status: string }
  | { result: "not_found" };

export interface DecideInput {
  to: "accepted" | "declined" | "cancelled";
  /** Statuses the booking may have now; anything else leaves it unchanged. */
  from: BookingStatus[];
  message: string | null;
  now: DateTime;
  /** Accept only: the hold must not have lapsed and the gig must not have started. */
  requireLiveHold: boolean;
  /** Accept and decline set decided_at. */
  setDecidedAt: boolean;
  /** Cancel only: who asked for it. The artist, or the client by phone ("At the client's request"). */
  cancelledBy?: "artist" | "client";
}

/** A manual gig as stored by create_manual_gig (migration 0008). */
export interface NewManualGigRow {
  code: string;
  startsAt: DateTime;
  endsAt: DateTime;
  blockRange: Interval;
  clientName: string;
  email: string | null;
  phone: string | null;
  eventType: string;
  venueName: string;
  venueAddress: string | null;
  guests: number | null;
  notes: string | null;
  locale: Locale;
  actIds: ActId[];
}

export type ManualGigDbResult =
  | { result: "created"; id: string; code: string; expired: string[] }
  | { result: "slot_taken"; clashCode: string | null; expired: string[] }
  | { result: "code_taken"; expired: string[] };

/** Add gig in admin (plan section 19), after the API's input checks. */
export interface ManualGigInput {
  acts: ActId[];
  /** ISO 8601 instant. Any minute, past or future. */
  start: string;
  hours: number;
  clientName: string;
  email: string | null;
  phone: string | null;
  eventType: string;
  venueName: string;
  venueAddress: string | null;
  guests: number | null;
  notes: string | null;
  locale: Locale;
  /** "Add anyway": skips the calendar and blocked-period check. Never skips the booking check. */
  force?: boolean;
  /** "Email a confirmation to the client"; needs an email. */
  sendConfirmation?: boolean;
  /**
   * "Create gig" on an enquiry (section 23): once the gig is saved, the
   * enquiry gets its booking_id and is marked answered.
   */
  enquiryId?: string | null;
}

export interface AdminBookingStore extends EffectsStore {
  list(statuses?: BookingStatus[]): Promise<AdminBooking[]>;
  get(id: string): Promise<AdminBooking | null>;
  /** One conditional UPDATE. Returns false when the booking did not meet the conditions. */
  decide(id: string, input: DecideInput): Promise<boolean>;
  /** change_booking_time (migration 0005): one transaction. */
  changeTime(id: string, start: DateTime, end: DateTime, blockRange: Interval): Promise<ChangeTimeDbResult>;
  /** create_manual_gig (migration 0008): one transaction. */
  insertManualGig(row: NewManualGigRow): Promise<ManualGigDbResult>;
  /**
   * The code of an accepted booking, or a pending one whose hold is live at
   * `now`, whose block_range overlaps `range`; null when there is none.
   */
  findActiveClash(range: Interval, now: DateTime): Promise<string | null>;
}

export interface ConflictTime {
  start: string;
  end: string;
}

export type AdminActionResult =
  | { ok: true; booking: AdminBooking; /** Add gig from an enquiry only: whether the enquiry was linked to the gig. */ enquiryLinked?: boolean }
  | { ok: false; status: 400; error: "invalid_request"; fieldErrors: Record<string, string[]> }
  | { ok: false; status: 404; error: "not_found" }
  | { ok: false; status: 409; error: "not_pending" | "hold_lapsed" | "gig_started" | "not_active" | "not_accepted" }
  | { ok: false; status: 409; error: "calendar_conflict"; conflicts: ConflictTime[] }
  | { ok: false; status: 409; error: "slot_taken"; clashCode: string | null }
  | { ok: false; status: 503; error: "calendar_unavailable" };

export interface AdminBookingDeps {
  store: AdminBookingStore;
  availability: Pick<AvailabilityService, "freshConflicts">;
  loadConfig(): Promise<AvailabilityConfig>;
  calendar: CalendarWriter;
  sendEmail: EmailSender;
  appUrl: string;
  /** Enquiries, for Add gig from an enquiry (section 23). */
  enquiries?: Pick<EnquiryStore, "get" | "linkBooking">;
  now?: () => DateTime;
  newCode?: () => string;
  log?: (line: string) => void;
}

const MAX_CODE_ATTEMPTS = 3;

const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;

function cleanMessage(message: string | null | undefined): string | null {
  const text = message?.trim();
  return text ? text : null;
}

export function createAdminBookingService(deps: AdminBookingDeps) {
  const now = deps.now ?? (() => DateTime.utc());
  const newCode = deps.newCode ?? generateBookingCode;
  const log = deps.log ?? ((line: string) => console.error(line));
  const effects = createBookingEffects({ store: deps.store, calendar: deps.calendar, sendEmail: deps.sendEmail, appUrl: deps.appUrl, log });

  /** Fresh calendar read for `range`; null when Google cannot be read. */
  async function conflictsFor(range: Interval): Promise<ConflictTime[] | null> {
    try {
      const busy = await deps.availability.freshConflicts(range);
      return busy.map((b) => ({ start: iso(b.start), end: iso(b.end) }));
    } catch (error) {
      if (error instanceof CalendarError) {
        log(`admin: calendar unavailable (${error.kind})`);
        return null;
      }
      throw error;
    }
  }

  /** Why a pending booking cannot be accepted right now, or null. */
  function acceptRefusal(b: AdminBooking, at: DateTime): "not_pending" | "hold_lapsed" | "gig_started" | null {
    if (b.status !== "pending") return "not_pending";
    if (b.expiresAt <= at) return "hold_lapsed";
    if (b.start <= at) return "gig_started";
    return null;
  }

  async function reload(id: string): Promise<AdminBooking> {
    const b = await deps.store.get(id);
    if (!b) throw new Error("Booking disappeared");
    return b;
  }

  return {
    list(statuses?: BookingStatus[]) {
      return deps.store.list(statuses);
    },

    /**
     * pending -> accepted. Refused unless the hold is live and the gig is in the
     * future (section 5, edge case 2). Reads the calendars fresh; anything busy
     * over the booking's block range returns calendar_conflict unless `force`
     * (edge case 4). With `force` the calendar is not read at all.
     */
    async accept(id: string, input: { message?: string | null; force?: boolean }): Promise<AdminActionResult> {
      const b = await deps.store.get(id);
      if (!b) return { ok: false, status: 404, error: "not_found" };
      const refusal = acceptRefusal(b, now());
      if (refusal) return { ok: false, status: 409, error: refusal };

      if (!input.force) {
        const conflicts = await conflictsFor(b.blockRange);
        if (conflicts === null) return { ok: false, status: 503, error: "calendar_unavailable" };
        if (conflicts.length > 0) return { ok: false, status: 409, error: "calendar_conflict", conflicts };
      }

      const message = cleanMessage(input.message);
      const at = now();
      const done = await deps.store.decide(id, { to: "accepted", from: ["pending"], message, now: at, requireLiveHold: true, setDecidedAt: true });
      if (!done) {
        // Changed meanwhile (expired, declined, or the time passed).
        const fresh = await deps.store.get(id);
        if (!fresh) return { ok: false, status: 404, error: "not_found" };
        return { ok: false, status: 409, error: acceptRefusal(fresh, at) ?? "not_pending" };
      }

      const config = await deps.loadConfig();
      const accepted = await reload(id);
      await Promise.all([
        effects.writeEvent(accepted, config, true),
        effects.email(
          "client: accepted",
          accepted.email,
          bookingAcceptedEmail(accepted, effects.templateContext(config), message),
          `booking-${id}-accepted`,
        ),
      ]);
      return { ok: true, booking: await reload(id) };
    },

    /** pending -> declined: deletes the calendar event; the slot is free again. */
    async decline(id: string, input: { message?: string | null }): Promise<AdminActionResult> {
      return finish(id, "declined", ["pending"], "not_pending", input.message);
    },

    /**
     * pending or accepted -> cancelled, also after the gig date (section 5).
     * `clientRequested`: the client asked (by phone); recorded as cancelled
     * by the client, and the email says it was cancelled at their request.
     */
    async cancel(id: string, input: { message?: string | null; clientRequested?: boolean }): Promise<AdminActionResult> {
      return finish(id, "cancelled", ["pending", "accepted"], "not_active", input.message, input.clientRequested === true);
    },

    /**
     * Moves an accepted gig (edge case 7). The new block range uses the
     * booking's acts' buffers. Calendars are read fresh; the database then
     * checks other bookings and updates the times in one transaction. On any
     * clash nothing changes. Not bound to bookable hours, notice or slot step:
     * the artist agreed the new time with the client.
     */
    async changeTime(id: string, input: { start: string; hours: number }): Promise<AdminActionResult> {
      const b = await deps.store.get(id);
      if (!b) return { ok: false, status: 404, error: "not_found" };
      if (b.status !== "accepted") return { ok: false, status: 409, error: "not_accepted" };

      const start = DateTime.fromISO(input.start, { zone: "utc" });
      const end = start.plus({ minutes: Math.round(input.hours * 60) });
      if (start <= now()) {
        return { ok: false, status: 400, error: "invalid_request", fieldErrors: { start: ["The new start must be in the future"] } };
      }

      const config = await deps.loadConfig();
      const blockRange = blockRangeFor({ start, end }, buffersFor(b.actIds, config.acts));
      const conflicts = await conflictsFor(blockRange);
      if (conflicts === null) return { ok: false, status: 503, error: "calendar_unavailable" };
      if (conflicts.length > 0) return { ok: false, status: 409, error: "calendar_conflict", conflicts };

      const result = await deps.store.changeTime(id, start, end, blockRange);
      if (result.result === "not_found") return { ok: false, status: 404, error: "not_found" };
      if (result.result === "not_accepted") return { ok: false, status: 409, error: "not_accepted" };
      const expiredWork = effects.handleExpired(result.expired, config);
      if (result.result === "slot_taken") {
        await expiredWork;
        return { ok: false, status: 409, error: "slot_taken", clashCode: result.clashCode };
      }

      const moved = await reload(id);
      await Promise.all([
        effects.writeEvent(moved, config, true),
        effects.email(
          "client: time changed",
          moved.email,
          timeChangedEmail(moved, effects.templateContext(config), { start: result.oldStart, end: result.oldEnd }),
          `booking-${id}-time-${start.toMillis()}-${end.toMillis()}`,
        ),
        expiredWork,
      ]);
      return { ok: true, booking: await reload(id) };
    },

    /**
     * Add gig (plan section 19): stored as an accepted booking with source
     * 'manual'. Not bound to bookable hours, notice, horizon or slot step; past
     * dates are allowed. Uses the acts' buffers like a website booking.
     *
     * 1. Another pending or accepted booking in the way: 409 slot_taken naming
     *    it, with no override (edge case 13). Checked first, so "Add anyway" is
     *    never offered for a clash it cannot get past; the database checks
     *    again on insert.
     * 2. Unless `force`: a fresh read of the calendars plus the blocked periods;
     *    anything busy over the block range returns calendar_conflict (edge
     *    case 14).
     * 3. Insert (create_manual_gig), then a confirmed Gigs calendar event
     *    unless the gig has already ended, and the confirmation email only when
     *    asked for and there is an email.
     */
    async createManualGig(input: ManualGigInput): Promise<AdminActionResult> {
      const config = await deps.loadConfig();
      const known = new Set(config.acts.map((a) => a.id));
      const unknown = input.acts.filter((a) => !known.has(a));
      if (unknown.length > 0) {
        return { ok: false, status: 400, error: "invalid_request", fieldErrors: { acts: [`Unknown act: ${unknown.join(", ")}`] } };
      }
      const email = input.email?.trim() || null;
      if (input.sendConfirmation && !email) {
        return { ok: false, status: 400, error: "invalid_request", fieldErrors: { sendConfirmation: ["A confirmation needs an email address"] } };
      }
      const enquiryId = input.enquiryId ?? null;
      if (enquiryId && !(deps.enquiries && (await deps.enquiries.get(enquiryId)))) {
        return { ok: false, status: 400, error: "invalid_request", fieldErrors: { enquiryId: ["Unknown enquiry"] } };
      }

      const start = DateTime.fromISO(input.start, { zone: "utc" });
      const end = start.plus({ minutes: Math.round(input.hours * 60) });
      const blockRange = blockRangeFor({ start, end }, buffersFor(input.acts, config.acts));

      const clash = await deps.store.findActiveClash(blockRange, now());
      if (clash) return { ok: false, status: 409, error: "slot_taken", clashCode: clash };

      if (!input.force) {
        const conflicts = await conflictsFor(blockRange);
        if (conflicts === null) return { ok: false, status: 503, error: "calendar_unavailable" };
        if (conflicts.length > 0) return { ok: false, status: 409, error: "calendar_conflict", conflicts };
      }

      const row: Omit<NewManualGigRow, "code"> = {
        startsAt: start,
        endsAt: end,
        blockRange,
        clientName: input.clientName.trim(),
        email,
        phone: input.phone?.trim() || null,
        eventType: input.eventType.trim(),
        venueName: input.venueName.trim(),
        venueAddress: input.venueAddress?.trim() || null,
        guests: input.guests ?? null,
        notes: input.notes?.trim() ? input.notes : null,
        locale: input.locale,
        actIds: input.acts,
      };
      let attempt = await deps.store.insertManualGig({ ...row, code: newCode() });
      for (let i = 1; attempt.result === "code_taken" && i < MAX_CODE_ATTEMPTS; i++) {
        attempt = await deps.store.insertManualGig({ ...row, code: newCode() });
      }
      const inserted = attempt;
      if (inserted.result === "code_taken") throw new Error("Could not find an unused booking code");
      const expiredWork = effects.handleExpired(inserted.expired, config);
      if (inserted.result === "slot_taken") {
        await expiredWork;
        return { ok: false, status: 409, error: "slot_taken", clashCode: inserted.clashCode };
      }

      const gig = await reload(inserted.id);
      // The gig is saved whatever happens next; a link that fails is reported, not undone.
      const linkWork = enquiryId
        ? deps.enquiries!.linkBooking(enquiryId, gig.id).catch(() => {
            log(`booking ${gig.code}: could not link the enquiry to the gig`);
            return false;
          })
        : Promise.resolve(undefined);
      const [enquiryLinked] = await Promise.all([
        linkWork,
        // A gig that has already ended gets no event (section 19).
        gig.end > now() ? effects.writeEvent(gig, config, true) : Promise.resolve(true),
        input.sendConfirmation
          ? effects.email(
              "client: manual gig confirmation",
              gig.email,
              manualGigConfirmationEmail(gig, effects.templateContext(config)),
              `booking-${gig.id}-manual-confirmation`,
            )
          : Promise.resolve(),
        expiredWork,
      ]);
      return { ok: true, booking: await reload(inserted.id), ...(enquiryId ? { enquiryLinked: enquiryLinked === true } : {}) };
    },
  };

  async function finish(
    id: string,
    to: "declined" | "cancelled",
    from: BookingStatus[],
    refusal: "not_pending" | "not_active",
    rawMessage: string | null | undefined,
    clientRequested = false,
  ): Promise<AdminActionResult> {
    const b = await deps.store.get(id);
    if (!b) return { ok: false, status: 404, error: "not_found" };
    if (!from.includes(b.status)) return { ok: false, status: 409, error: refusal };

    const message = cleanMessage(rawMessage);
    const done = await deps.store.decide(id, {
      to,
      from,
      message,
      now: now(),
      requireLiveHold: false,
      setDecidedAt: to === "declined",
      ...(to === "cancelled" ? { cancelledBy: clientRequested ? ("client" as const) : ("artist" as const) } : {}),
    });
    if (!done) return { ok: false, status: 409, error: refusal };

    const config = await deps.loadConfig();
    const changed = await reload(id);
    const ctx = effects.templateContext(config);
    const content =
      to === "declined"
        ? bookingDeclinedEmail(changed, ctx, message)
        : bookingCancelledEmail(changed, ctx, message, { byClient: clientRequested, withdrawn: clientRequested && b.status === "pending" });
    await Promise.all([effects.removeEvent(changed, config), effects.email(`client: ${to}`, changed.email, content, `booking-${id}-${to}`)]);
    return { ok: true, booking: await reload(id) };
  }
}

export type AdminBookingService = ReturnType<typeof createAdminBookingService>;
