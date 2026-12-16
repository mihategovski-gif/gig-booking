// Client cancel and reschedule (plan section 24, milestone 13).
//
// A client may cancel or move an accepted gig online while its start date is
// at least `client_change_days` calendar days after today (artist's timezone),
// and withdraw a pending request at any time before the artist decides. A
// reschedule keeps the length and acts; the new start must be a free time for
// the artist (getFreeSlots, with the booking itself ignored and a fresh
// calendar read) on a date that also meets the deadline. Changes that pass take
// effect at once; the artist is told by email.
//
// The status link is often forwarded, so it allows nothing by itself: every
// action needs the one-time link emailed to the booking's address (a token,
// stored only as its SHA-256 hash, valid 60 minutes, void after a successful
// action). The database functions of migration 0012 re-check the link, status
// and deadline inside one transaction.
//
// Every dependency is injected so tests can use the test database, a fake
// calendar and a fake mailbox. Log lines never contain personal data.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { DateTime } from "luxon";
import { blockRangeFor, buffersFor, type BookingStatus, type Interval } from "./availability";
import { AvailabilityInputError, type AvailabilityConfig, type AvailabilityService, type SlotResult } from "./availability-service";
import { createBookingEffects, type EffectsStore } from "./booking-effects";
import { publicBooking, type PublicBooking, type PublicBookingRow } from "./booking-status";
import type { StoredBookingDetails } from "./bookings";
import { CalendarError, type CalendarWriter } from "./calendar";
import type { EmailSender } from "./email";
import {
  bookingCancelledEmail,
  changeLinkEmail,
  clientCancelledArtistEmail,
  clientMovedArtistEmail,
  timeChangedEmail,
} from "./email-templates";
import type { Settings } from "./types";

// ---------------------------------------------------------------------------
// Rules (pure)
// ---------------------------------------------------------------------------

/** How long an emailed change link works [DEFAULT]. */
export const CHANGE_LINK_MINUTES = 60;
/** At most one change link per booking in this many minutes [DEFAULT]. */
export const CHANGE_LINK_GAP_MINUTES = 5;
/** Longest reason a client may give when cancelling. */
export const CANCEL_REASON_MAX = 500;

/** The local calendar date (YYYY-MM-DD) of an instant in the artist's timezone. */
export function localDate(dt: DateTime, zone: string): string {
  return dt.setZone(zone).toISODate()!;
}

/**
 * The last local date on which a gig starting at `start` can still be
 * cancelled or moved online (rule 1): its start date minus `days`. A gig on
 * 20 January with 3 days: 17 January, all day.
 */
export function lastChangeDate(start: DateTime, zone: string, days: number): string {
  return start.setZone(zone).startOf("day").minus({ days }).toISODate()!;
}

/** The earliest local date a gig may be moved to today (rule 2): today plus `days`. */
export function earliestNewDate(now: DateTime, zone: string, days: number): string {
  return now.setZone(zone).startOf("day").plus({ days }).toISODate()!;
}

export interface ClientOptions {
  canCancel: boolean;
  canWithdraw: boolean;
  canReschedule: boolean;
  /** Accepted future gigs: the last day for online changes (YYYY-MM-DD), passed or not. */
  lastChangeDate: string | null;
}

export const NO_OPTIONS: ClientOptions = { canCancel: false, canWithdraw: false, canReschedule: false, lastChangeDate: null };

/** What the client may do online with this booking now (rules 1, 4 and 5). */
export function clientOptions(
  b: { status: BookingStatus; start: DateTime; expiresAt: DateTime; email: string | null },
  now: DateTime,
  settings: Pick<Settings, "timezone" | "clientChangeDays">,
): ClientOptions {
  if (b.start <= now) return NO_OPTIONS;
  if (b.status === "accepted") {
    const last = lastChangeDate(b.start, settings.timezone, settings.clientChangeDays);
    const open = b.email !== null && localDate(now, settings.timezone) <= last;
    return { canCancel: open, canWithdraw: false, canReschedule: open, lastChangeDate: last };
  }
  if (b.status === "pending" && b.expiresAt > now && b.email !== null) {
    return { ...NO_OPTIONS, canWithdraw: true };
  }
  return NO_OPTIONS;
}

export const anyOption = (o: ClientOptions) => o.canCancel || o.canWithdraw || o.canReschedule;

export function newChangeToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashChangeToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A token as it may arrive: 43 base64url characters. */
export const CHANGE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const managePath = (b: { locale: "mk" | "en"; code: string }) => `/${b.locale}/booking/${b.code}/manage`;
export const manageUrl = (appUrl: string, b: { locale: "mk" | "en"; code: string }, token: string) =>
  `${appUrl}${managePath(b)}?token=${encodeURIComponent(token)}`;

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/** A booking with what the client's actions need. */
export interface ClientBooking extends StoredBookingDetails {
  status: BookingStatus;
  artistMessage: string | null;
  cancelledBy: "artist" | "client" | null;
  /** The client withdrew it while it was pending. */
  withdrawn: boolean;
  manageTokenHash: string | null;
  manageTokenExpiresAt: DateTime | null;
}

export type ClientCancelDbResult =
  | { result: "cancelled" | "withdrawn" | "invalid_link" | "not_changeable" | "too_late" | "not_found" };

export type ClientRescheduleDbResult =
  | { result: "changed"; oldStart: DateTime; oldEnd: DateTime; expired: string[] }
  | { result: "slot_taken"; clashCode: string | null; expired: string[] }
  | { result: "invalid_link" | "not_changeable" | "too_late" | "too_soon" | "invalid" | "not_found" };

export interface ClientChangeStore extends EffectsStore {
  getByCode(code: string): Promise<ClientBooking | null>;
  /** issue_manage_token (0012): stores the hash unless the current link expires after `notBefore`. */
  issueToken(id: string, hash: string, expiresAt: DateTime, notBefore: DateTime): Promise<boolean>;
  /** client_cancel_booking (0012): one transaction. */
  cancel(id: string, hash: string, reason: string | null, now: DateTime): Promise<ClientCancelDbResult>;
  /** client_reschedule_booking (0012): one transaction. */
  reschedule(id: string, hash: string, start: DateTime, end: DateTime, blockRange: Interval, now: DateTime): Promise<ClientRescheduleDbResult>;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export type ClientChangeError =
  | { ok: false; status: 401; error: "invalid_link" }
  | { ok: false; status: 409; error: "too_late" | "not_changeable" }
  | { ok: false; status: 409; error: "slot_taken" }
  | { ok: false; status: 400; error: "invalid_request"; fieldErrors: Record<string, string[]> }
  | { ok: false; status: 503; error: "calendar_unavailable" };

export interface ClientView {
  ok: true;
  booking: PublicBooking;
  options: ClientOptions;
  /** Reschedule only: the earliest date a gig may be moved to today. */
  earliestDate: string;
  /** Reschedule only: the last bookable date (the booking horizon). */
  lastDate: string;
  /** The booking's length in hours, for the date and time panels. */
  hours: number;
  timezone: string;
}

export type ClientAvailability =
  | { ok: true; body: { month: string; dates: Record<string, boolean> } | { date: string; slots: SlotResult[] } }
  | ClientChangeError;

export interface ClientChangeDeps {
  store: ClientChangeStore;
  availability: Pick<AvailabilityService, "monthAvailability" | "dateSlots">;
  loadConfig(): Promise<AvailabilityConfig>;
  calendar: CalendarWriter;
  sendEmail: EmailSender;
  /** Public base URL, no trailing slash. */
  appUrl: string;
  /** The ADMIN_EMAIL addresses: each receives the artist's notifications; none when empty. */
  adminEmails: readonly string[];
  now?: () => DateTime;
  newToken?: () => string;
  log?: (line: string) => void;
}

const hoursOf = (b: { start: DateTime; end: DateTime }) => (b.end.toMillis() - b.start.toMillis()) / 3_600_000;

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

function cleanReason(reason: string | null | undefined): string | null {
  const text = reason?.trim();
  return text ? text.slice(0, CANCEL_REASON_MAX) : null;
}

function publicRow(b: ClientBooking): PublicBookingRow {
  return {
    code: b.code,
    status: b.status,
    actIds: b.actIds,
    start: b.start,
    end: b.end,
    expiresAt: b.expiresAt,
    eventType: b.eventType,
    venueName: b.venueName,
    email: b.email,
    artistMessage: b.artistMessage,
    locale: b.locale,
    cancelledBy: b.cancelledBy,
    withdrawn: b.withdrawn,
  };
}

export function createClientChangeService(deps: ClientChangeDeps) {
  const now = deps.now ?? (() => DateTime.utc());
  const newToken = deps.newToken ?? newChangeToken;
  const log = deps.log ?? ((line: string) => console.error(line));
  const effects = createBookingEffects({ store: deps.store, calendar: deps.calendar, sendEmail: deps.sendEmail, appUrl: deps.appUrl, log });

  /** The booking when `token` is its live change link; null otherwise. */
  async function withLink(code: string, token: string, at: DateTime) {
    if (!CHANGE_TOKEN.test(token)) return null;
    const b = await deps.store.getByCode(code);
    if (!b || !b.manageTokenHash || !b.manageTokenExpiresAt || b.manageTokenExpiresAt <= at) return null;
    return sameHash(b.manageTokenHash, hashChangeToken(token)) ? b : null;
  }

  const invalidLink = { ok: false, status: 401, error: "invalid_link" } as const;

  /** Why an action is refused: the deadline passed, or nothing can be done online. */
  function refusal(b: ClientBooking, at: DateTime): "too_late" | "not_changeable" {
    return b.status === "accepted" && b.email !== null && b.start > at ? "too_late" : "not_changeable";
  }

  async function view(b: ClientBooking, config: AvailabilityConfig, at: DateTime): Promise<ClientView> {
    const { settings } = config;
    return {
      ok: true,
      booking: publicBooking(publicRow(b), at),
      options: clientOptions(b, at, settings),
      earliestDate: earliestNewDate(at, settings.timezone, settings.clientChangeDays),
      lastDate: at.setZone(settings.timezone).startOf("day").plus({ days: settings.horizonDays }).toISODate()!,
      hours: hoursOf(b),
      timezone: settings.timezone,
    };
  }

  async function reloadView(code: string, config: AvailabilityConfig): Promise<ClientView> {
    const b = await deps.store.getByCode(code);
    if (!b) throw new Error("Booking disappeared");
    return view(b, config, now());
  }

  return {
    /**
     * "Cancel or change" on the status page: emails a one-time change link to
     * the booking's address. Says nothing back: unknown codes, bookings with
     * no online option and a link sent less than 5 minutes ago all end the
     * same way, with no email.
     */
    async sendLink(code: string): Promise<void> {
      const at = now();
      const b = await deps.store.getByCode(code);
      if (!b || !b.email) return;
      const config = await deps.loadConfig();
      if (!anyOption(clientOptions(b, at, config.settings))) return;

      const token = newToken();
      const hash = hashChangeToken(token);
      const expiresAt = at.plus({ minutes: CHANGE_LINK_MINUTES });
      const notBefore = expiresAt.minus({ minutes: CHANGE_LINK_GAP_MINUTES });
      if (!(await deps.store.issueToken(b.id, hash, expiresAt, notBefore))) return;

      await effects.email(
        "client: change link",
        b.email,
        changeLinkEmail(b, effects.templateContext(config), { url: manageUrl(deps.appUrl, b, token), validUntil: expiresAt }),
        `booking-${b.id}-link-${hash.slice(0, 16)}`,
      );
    },

    /** The manage page: the booking and what the client may do, or invalid_link. */
    async view(code: string, token: string): Promise<ClientView | ClientChangeError> {
      const at = now();
      const b = await withLink(code, token, at);
      if (!b) return invalidLink;
      return view(b, await deps.loadConfig(), at);
    },

    /**
     * Free dates or start times to move the gig to: the shapes of
     * GET /api/availability, with the booking itself ignored and dates before
     * the earliest new date removed. Never busy intervals.
     */
    async availability(code: string, token: string, q: { month: string } | { date: string }): Promise<ClientAvailability> {
      const at = now();
      const b = await withLink(code, token, at);
      if (!b) return invalidLink;
      const config = await deps.loadConfig();
      if (!clientOptions(b, at, config.settings).canReschedule) return { ok: false, status: 409, error: refusal(b, at) };

      const earliest = earliestNewDate(at, config.settings.timezone, config.settings.clientChangeDays);
      const input = { hours: hoursOf(b), acts: b.actIds };
      const opts = { forBooking: { id: b.id } };
      try {
        if ("month" in q) {
          const month = await deps.availability.monthAvailability({ ...input, month: q.month }, opts);
          const dates = Object.fromEntries(Object.entries(month.dates).map(([d, free]) => [d, free && d >= earliest]));
          return { ok: true, body: { month: month.month, dates } };
        }
        if (q.date < earliest) return { ok: true, body: { date: q.date, slots: [] } };
        const day = await deps.availability.dateSlots({ ...input, date: q.date }, opts);
        const current = b.start.toMillis();
        const slots = day.slots.filter((s) => {
          const start = DateTime.fromISO(s.start, { zone: "utc" });
          return start.toMillis() !== current && localDate(start, config.settings.timezone) >= earliest;
        });
        return { ok: true, body: { date: day.date, slots } };
      } catch (error) {
        if (error instanceof CalendarError) {
          log(`client change: calendar unavailable (${error.kind})`);
          return { ok: false, status: 503, error: "calendar_unavailable" };
        }
        throw error;
      }
    },

    /** Cancels an accepted gig before the deadline, or withdraws a pending request (rules 1, 3 and 4). */
    async cancel(code: string, token: string, rawReason: string | null | undefined): Promise<ClientView | ClientChangeError> {
      const at = now();
      const b = await withLink(code, token, at);
      if (!b) return invalidLink;
      const config = await deps.loadConfig();
      const options = clientOptions(b, at, config.settings);
      if (!options.canCancel && !options.canWithdraw) return { ok: false, status: 409, error: refusal(b, at) };

      const reason = cleanReason(rawReason);
      const result = await deps.store.cancel(b.id, hashChangeToken(token), reason, at);
      switch (result.result) {
        case "cancelled":
        case "withdrawn":
          break;
        case "invalid_link":
        case "not_found":
          return invalidLink;
        case "too_late":
        case "not_changeable":
          return { ok: false, status: 409, error: result.result };
      }

      const withdrawn = result.result === "withdrawn";
      const ctx = effects.templateContext(config);
      const changed = (await deps.store.getByCode(code))!;
      await Promise.all([
        effects.removeEvent(changed, config),
        effects.email(
          `client: ${withdrawn ? "withdrawn" : "cancelled"} by client`,
          changed.email,
          bookingCancelledEmail(changed, ctx, null, { byClient: true, withdrawn }),
          `booking-${b.id}-client-${withdrawn ? "withdrawn" : "cancelled"}`,
        ),
        effects.emailAdmins(
          "artist: client cancelled",
          deps.adminEmails,
          clientCancelledArtistEmail(changed, ctx, { withdrawn, reason }),
          `booking-${b.id}-artist-client-cancelled`,
        ),
      ]);
      return reloadView(code, config);
    },

    /**
     * Moves an accepted gig to `start` (rule 2): same length and acts, a local
     * date at least the deadline away, and a start the availability function
     * offers now with a fresh calendar read and the booking itself ignored.
     * The database then checks other bookings and the deadline again and moves
     * it in one transaction; on any clash nothing changes.
     */
    async reschedule(code: string, token: string, rawStart: string): Promise<ClientView | ClientChangeError> {
      const at = now();
      const b = await withLink(code, token, at);
      if (!b) return invalidLink;
      const config = await deps.loadConfig();
      const zone = config.settings.timezone;
      if (!clientOptions(b, at, config.settings).canReschedule) return { ok: false, status: 409, error: refusal(b, at) };

      const start = DateTime.fromISO(rawStart, { zone: "utc" });
      const tooSoon: ClientChangeError = { ok: false, status: 400, error: "invalid_request", fieldErrors: { start: ["The new date is too soon"] } };
      if (!start.isValid) {
        return { ok: false, status: 400, error: "invalid_request", fieldErrors: { start: ["Must be an ISO 8601 date and time"] } };
      }
      if (localDate(start, zone) < earliestNewDate(at, zone, config.settings.clientChangeDays)) return tooSoon;
      const end = start.plus({ milliseconds: b.end.toMillis() - b.start.toMillis() });

      // A free start, read fresh. A gig belongs to its start date, or to the
      // day before when it starts after midnight in a window past midnight.
      let free = false;
      try {
        const day = start.setZone(zone).startOf("day");
        for (const date of [day, day.minus({ days: 1 })]) {
          const { slots } = await deps.availability.dateSlots(
            { date: date.toISODate()!, hours: hoursOf(b), acts: b.actIds },
            { fresh: true, forBooking: { id: b.id } },
          );
          if (slots.some((s) => DateTime.fromISO(s.start).toMillis() === start.toMillis())) {
            free = true;
            break;
          }
        }
      } catch (error) {
        if (error instanceof CalendarError) {
          log(`client change: calendar unavailable (${error.kind})`);
          return { ok: false, status: 503, error: "calendar_unavailable" };
        }
        if (error instanceof AvailabilityInputError) return { ok: false, status: 409, error: "not_changeable" };
        throw error;
      }
      if (!free || start.toMillis() === b.start.toMillis()) return { ok: false, status: 409, error: "slot_taken" };

      const blockRange = blockRangeFor({ start, end }, buffersFor(b.actIds, config.acts));
      const result = await deps.store.reschedule(b.id, hashChangeToken(token), start, end, blockRange, at);
      if (result.result !== "changed") {
        if (result.result === "slot_taken") {
          await effects.handleExpired(result.expired, config);
          return { ok: false, status: 409, error: "slot_taken" };
        }
        if (result.result === "invalid_link" || result.result === "not_found") return invalidLink;
        if (result.result === "too_soon" || result.result === "invalid") return tooSoon;
        return { ok: false, status: 409, error: result.result };
      }

      const moved = (await deps.store.getByCode(code))!;
      const ctx = effects.templateContext(config);
      const previous = { start: result.oldStart, end: result.oldEnd };
      const after = clientOptions(moved, now(), config.settings);
      await Promise.all([
        effects.writeEvent(moved, config, true),
        effects.email(
          "client: time changed by client",
          moved.email,
          timeChangedEmail(moved, ctx, previous, { byClient: true, lastChangeDate: after.lastChangeDate }),
          `booking-${b.id}-client-time-${start.toMillis()}`,
        ),
        effects.emailAdmins(
          "artist: client changed the time",
          deps.adminEmails,
          clientMovedArtistEmail(moved, ctx, previous),
          `booking-${b.id}-artist-client-time-${start.toMillis()}`,
        ),
        effects.handleExpired(result.expired, config),
      ]);
      return reloadView(code, config);
    },
  };
}

export type ClientChangeService = ReturnType<typeof createClientChangeService>;
