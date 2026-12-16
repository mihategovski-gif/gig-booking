// Availability service: gathers settings, calendars, bookings and blocked
// periods, builds the busy list (plan section 6.2) and asks the pure
// getFreeSlots for free start times. Only free start times leave this module.
//
// Data sources are injected so tests can use fakes; lib/availability-data.ts
// provides the real ones.

import { DateTime } from "luxon";
import { bookingBusyIntervals, getFreeSlots, mergeIntervals, overlaps, type BookingStatus, type Interval } from "./availability";
import { CalendarError, toCalendarError, type CalendarReader } from "./calendar";
import { formatSlotLabel } from "./time";
import type { Act, ActId, BookableHours, Settings } from "./types";

export const CALENDAR_CACHE_TTL_MS = 60_000;

export interface AvailabilityConfig {
  settings: Settings;
  bookableHours: BookableHours[];
  acts: Act[];
}

export interface StoredBooking {
  /** Lets a client's reschedule ignore the booking being moved (section 24). */
  id?: string;
  status: BookingStatus;
  expiresAt: DateTime;
  blockRange: Interval;
}

/** Database reads availability needs. */
export interface AvailabilityData {
  loadConfig(): Promise<AvailabilityConfig>;
  /** Pending and accepted bookings whose block_range overlaps `range`. */
  loadBookings(range: Interval): Promise<StoredBooking[]>;
  /** Blocked periods overlapping `range`. */
  loadBlockedPeriods(range: Interval): Promise<Interval[]>;
}

/** Input that passed Zod but breaks a rule stored in settings (unknown act, length out of range). */
export class AvailabilityInputError extends Error {
  constructor(readonly fieldErrors: Record<string, string[]>) {
    super("Invalid availability request");
    this.name = "AvailabilityInputError";
  }
}

export interface SlotResult {
  start: string;
  end: string;
  label: string;
}

/**
 * Told about every Google read (plan section 7.4): a permission or not-found
 * failure emails the artist and shows the admin banner; a good read clears the
 * banner. Must not throw.
 */
export interface CalendarHealth {
  ok(): Promise<void>;
  failed(error: CalendarError, settings: Settings): Promise<void>;
}

export interface AvailabilityServiceOptions {
  data: AvailabilityData;
  calendar: CalendarReader;
  health?: CalendarHealth;
  /** Current time; injectable for tests. */
  now?: () => DateTime;
  cacheTtlMs?: number;
}

export interface ReadOptions {
  /** Skip the 60-second calendar cache (final checks: booking creation, Accept, Change time). */
  fresh?: boolean;
  /**
   * Free times for moving this booking (client reschedule, section 24): the
   * booking itself is not busy, and its length and acts are taken as stored,
   * so the checks against the current settings (active acts, allowed lengths)
   * are skipped. Everything else (hours, buffers, notice, horizon, calendars,
   * blocked periods, other bookings) applies as usual.
   */
  forBooking?: { id: string };
}

export function createAvailabilityService(options: AvailabilityServiceOptions) {
  const { data, calendar } = options;
  const now = options.now ?? (() => DateTime.utc());
  const ttl = options.cacheTtlMs ?? CALENDAR_CACHE_TTL_MS;

  // Calendar busy intervals per month, kept for `ttl`. Failures are never cached.
  const cache = new Map<string, { at: number; busy: Promise<Interval[]> }>();

  /** Reads Google now: blocking calendars (free/busy) and hand-made Gigs events. */
  async function readCalendars(range: Interval, settings: Settings): Promise<Interval[]> {
    const gigsId = settings.gigsCalendarId?.trim();
    if (!gigsId) {
      throw new CalendarError("The Gigs calendar is not set in settings", "not_configured");
    }
    const blockingIds = settings.blockingCalendarIds.map((id) => id.trim()).filter(Boolean);
    let busy: Interval[];
    try {
      const [blocking, gigs] = await Promise.all([
        calendar.blockingBusy(blockingIds, range),
        calendar.gigsHandMadeBusy(gigsId, range, settings.timezone),
      ]);
      busy = [...blocking, ...gigs];
    } catch (error) {
      const e = toCalendarError(error);
      await options.health?.failed(e, settings).catch(() => {});
      throw e;
    }
    await options.health?.ok().catch(() => {});
    return busy;
  }

  async function calendarBusy(month: string, range: Interval, settings: Settings, fresh: boolean): Promise<Interval[]> {
    const gigsId = settings.gigsCalendarId?.trim();
    if (!gigsId) {
      throw new CalendarError("The Gigs calendar is not set in settings", "not_configured");
    }
    const blockingIds = settings.blockingCalendarIds.map((id) => id.trim()).filter(Boolean);
    const key = [month, range.start.toMillis(), range.end.toMillis(), settings.timezone, gigsId, ...blockingIds].join("|");

    const nowMs = now().toMillis();
    for (const [k, entry] of cache) if (nowMs - entry.at >= ttl) cache.delete(k);

    const hit = cache.get(key);
    if (!fresh && hit) return hit.busy;

    const busy = readCalendars(range, settings);

    cache.set(key, { at: nowMs, busy });
    busy.catch(() => {
      if (cache.get(key)?.busy === busy) cache.delete(key);
    });
    return busy;
  }

  function checkRequest(config: AvailabilityConfig, hours: number, acts: ActId[]): void {
    const errors: Record<string, string[]> = {};
    const active = new Set(config.acts.filter((a) => a.isActive).map((a) => a.id));
    const unknown = acts.filter((a) => !active.has(a));
    if (unknown.length > 0) errors.acts = [`Unknown or inactive act: ${unknown.join(", ")}`];

    const { minHours, maxHours, durationStepMin } = config.settings;
    const minutes = Math.round(hours * 60);
    if (hours < minHours || hours > maxHours) {
      errors.hours = [`Length must be between ${minHours} and ${maxHours} hours`];
    } else if (Math.abs(hours * 60 - minutes) > 1e-9 || (minutes - Math.round(minHours * 60)) % durationStepMin !== 0) {
      errors.hours = [`Length must be in steps of ${durationStepMin} minutes`];
    }
    if (Object.keys(errors).length > 0) throw new AvailabilityInputError(errors);
  }

  /**
   * Everything busy that could touch a gig on any date of `month`:
   * from the day before the month (minus the largest setup) to two days after
   * it (plus the largest teardown), because a window may run past midnight.
   */
  async function busyForMonth(config: AvailabilityConfig, month: string, fresh: boolean, excludeId?: string): Promise<Interval[]> {
    const zone = config.settings.timezone;
    const monthStart = DateTime.fromISO(`${month}-01`, { zone }).startOf("day");
    const maxSetup = Math.max(0, ...config.acts.map((a) => a.setupMin));
    const maxTeardown = Math.max(0, ...config.acts.map((a) => a.teardownMin));
    const range: Interval = {
      start: monthStart.minus({ days: 1 }).minus({ minutes: maxSetup }).toUTC(),
      end: monthStart.plus({ months: 1, days: 2 }).plus({ minutes: maxTeardown }).toUTC(),
    };

    const [cal, bookings, blocks] = await Promise.all([
      calendarBusy(month, range, config.settings, fresh),
      data.loadBookings(range),
      data.loadBlockedPeriods(range),
    ]);
    const others = excludeId ? bookings.filter((b) => b.id !== excludeId) : bookings;
    return mergeIntervals([...cal, ...bookingBusyIntervals(others, now()), ...blocks]);
  }

  /** Whether `date` can hold any slot at all (today up to the horizon). Avoids pointless calendar reads. */
  function dateInBookableRange(config: AvailabilityConfig, date: string, at: DateTime): boolean {
    const today = at.setZone(config.settings.timezone).startOf("day");
    const first = today.toISODate()!;
    const last = today.plus({ days: config.settings.horizonDays }).toISODate()!;
    return date >= first && date <= last;
  }

  function slotsFor(config: AvailabilityConfig, date: string, hours: number, acts: ActId[], busy: Interval[], at: DateTime) {
    return getFreeSlots({
      date,
      hours,
      acts,
      settings: config.settings,
      bookableHours: config.bookableHours,
      actConfig: config.acts,
      busy,
      now: at,
    });
  }

  return {
    /** Which dates of `month` (YYYY-MM) have at least one free slot. */
    async monthAvailability(input: { month: string; hours: number; acts: ActId[] }, opts: ReadOptions = {}) {
      const config = await data.loadConfig();
      if (!opts.forBooking) checkRequest(config, input.hours, input.acts);
      const at = now();
      const zone = config.settings.timezone;

      const first = DateTime.fromISO(`${input.month}-01`, { zone });
      const days: string[] = [];
      for (let d = first; d.month === first.month; d = d.plus({ days: 1 })) days.push(d.toISODate()!);

      const dates: Record<string, boolean> = Object.fromEntries(days.map((d) => [d, false]));
      const candidates = days.filter((d) => dateInBookableRange(config, d, at));
      if (candidates.length === 0) return { month: input.month, dates };

      const busy = await busyForMonth(config, input.month, opts.fresh ?? false, opts.forBooking?.id);
      for (const d of candidates) {
        dates[d] = slotsFor(config, d, input.hours, input.acts, busy, at).length > 0;
      }
      return { month: input.month, dates };
    },

    /** Free start times on `date` (YYYY-MM-DD, artist's timezone). */
    async dateSlots(input: { date: string; hours: number; acts: ActId[] }, opts: ReadOptions = {}) {
      const config = await data.loadConfig();
      if (!opts.forBooking) checkRequest(config, input.hours, input.acts);
      const at = now();
      if (!dateInBookableRange(config, input.date, at)) return { date: input.date, slots: [] as SlotResult[] };

      const busy = await busyForMonth(config, input.date.slice(0, 7), opts.fresh ?? false, opts.forBooking?.id);
      const zone = config.settings.timezone;
      const slots: SlotResult[] = slotsFor(config, input.date, input.hours, input.acts, busy, at).map((s) => ({
        start: s.start.toUTC().toISO({ suppressMilliseconds: true })!,
        end: s.end.toUTC().toISO({ suppressMilliseconds: true })!,
        label: formatSlotLabel(s, zone),
      }));
      return { date: input.date, slots };
    },

    /**
     * Everything busy that overlaps `range`, read fresh from Google (no cache)
     * plus blocked periods: the check on Accept and on Change time (sections 6.3
     * and 8.2). Bookings are not included; the database's overlap constraint
     * guards against those. Returns merged intervals.
     */
    async freshConflicts(range: Interval): Promise<Interval[]> {
      const config = await data.loadConfig();
      const [cal, blocks] = await Promise.all([readCalendars(range, config.settings), data.loadBlockedPeriods(range)]);
      return mergeIntervals([...cal, ...blocks]).filter((i) => overlaps(i, range));
    },

    /** Drops all cached calendar reads (for example after a blocked period changes). */
    clearCache() {
      cache.clear();
    },
  };
}

export type AvailabilityService = ReturnType<typeof createAvailabilityService>;
