// Availability: pure slot logic (plan section 6). No I/O of any kind.
// Callers fetch settings, hours, acts, calendars and bookings, build the busy
// list with the helpers below, and pass everything in.

import { DateTime } from "luxon";
import type { Act, ActId, BookableHours, Settings } from "./types";
import { addWallClockMinutes, parseIsoDate, parseTimeOfDay, wallClockToUtc, type WallClock } from "./time";

export interface Interval {
  start: DateTime;
  end: DateTime;
}

export type BookingStatus = "pending" | "accepted" | "declined" | "cancelled" | "expired";

export interface GetFreeSlotsInput {
  /** YYYY-MM-DD in the artist's timezone. */
  date: string;
  /** Gig length in hours (real elapsed time). */
  hours: number;
  /** At least one. */
  acts: ActId[];
  settings: Pick<Settings, "timezone" | "slotStepMin" | "minNoticeHours" | "horizonDays">;
  bookableHours: BookableHours[];
  actConfig: Pick<Act, "id" | "setupMin" | "teardownMin">[];
  /** Already merged, UTC. */
  busy: Interval[];
  now: DateTime;
}

/** Setup is the largest setup among the chosen acts; teardown the largest teardown. */
export function buffersFor(
  acts: ActId[],
  actConfig: Pick<Act, "id" | "setupMin" | "teardownMin">[],
): { setupMin: number; teardownMin: number } {
  if (acts.length === 0) throw new Error("At least one act is required");
  let setupMin = 0;
  let teardownMin = 0;
  for (const id of acts) {
    const act = actConfig.find((a) => a.id === id);
    if (!act) throw new Error(`Unknown act: ${id}`);
    setupMin = Math.max(setupMin, act.setupMin);
    teardownMin = Math.max(teardownMin, act.teardownMin);
  }
  return { setupMin, teardownMin };
}

/** The gig plus its buffers: [start - setup, end + teardown). Stored as bookings.block_range. */
export function blockRangeFor(gig: Interval, buffers: { setupMin: number; teardownMin: number }): Interval {
  return {
    start: gig.start.minus({ minutes: buffers.setupMin }),
    end: gig.end.plus({ minutes: buffers.teardownMin }),
  };
}

/** Half-open intervals [a.start, a.end) and [b.start, b.end) overlap. */
export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Sorts and merges overlapping or touching intervals. Returns UTC DateTimes. */
export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => i.end > i.start)
    .map((i) => ({ start: i.start.toUTC(), end: i.end.toUTC() }))
    .sort((a, b) => a.start.toMillis() - b.start.toMillis());

  const merged: Interval[] = [];
  for (const current of sorted) {
    const last = merged[merged.length - 1];
    if (last && current.start <= last.end) {
      if (current.end > last.end) last.end = current.end;
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

/**
 * The block ranges of bookings that hold time (section 6.2): accepted, or pending
 * with expires_at still in the future. Lapsed pending bookings count as free even
 * if the scheduled job has not marked them expired yet.
 */
export function bookingBusyIntervals(
  bookings: { status: BookingStatus; expiresAt: DateTime; blockRange: Interval }[],
  now: DateTime,
): Interval[] {
  return bookings
    .filter((b) => b.status === "accepted" || (b.status === "pending" && b.expiresAt > now))
    .map((b) => b.blockRange);
}

/**
 * Free gig slots on `date` (plan section 6.1).
 *
 * A start is offered when the gig lies inside the bookable window for the date,
 * [start - setup, end + teardown) overlaps nothing busy, start >= now + notice,
 * and the date is within the booking horizon. Candidates are generated every slot
 * step in local wall-clock time; non-existent local times are skipped and a
 * repeated local time uses its first occurrence. Gig length is real elapsed time.
 */
export function getFreeSlots(input: GetFreeSlotsInput): Interval[] {
  const { date, hours, acts, settings, bookableHours, actConfig, busy, now } = input;
  const zone = settings.timezone;

  const day = parseIsoDate(date);
  if (!day) throw new Error(`Invalid date: ${date}`);
  if (!(hours > 0)) throw new Error(`Invalid gig length: ${hours}`);
  if (!(settings.slotStepMin > 0)) throw new Error(`Invalid slot step: ${settings.slotStepMin}`);

  const buffers = buffersFor(acts, actConfig);

  // Booking horizon: the date may be at most horizonDays after today (local).
  const today = now.setZone(zone).startOf("day");
  const lastBookableDate = today.plus({ days: settings.horizonDays }).toISODate();
  if (lastBookableDate === null || date > lastBookableDate) return [];

  // 1. Bookable window for the date's weekday.
  const weekday = DateTime.fromObject(day, { zone: "utc" }).weekday;
  const window = bookableHours.find((h) => h.weekday === weekday);
  if (!window || window.isClosed) return [];

  const opensMin = parseTimeOfDay(window.opensAt);
  const closesMin = parseTimeOfDay(window.closesAt);
  // closes <= opens: the window runs past midnight (equal means a full 24 hours).
  const windowLengthMin = closesMin > opensMin ? closesMin - opensMin : closesMin + 24 * 60 - opensMin;

  const midnight: WallClock = { ...day, hour: 0, minute: 0 };
  const opensWall = addWallClockMinutes(midnight, opensMin);
  const closesWall = addWallClockMinutes(opensWall, windowLengthMin);
  const windowEnd = resolveBoundary(closesWall, zone);

  const earliestStart = now.plus({ hours: settings.minNoticeHours });
  const busyUtc = busy.map((b) => ({ start: b.start.toUTC(), end: b.end.toUTC() }));

  const slots: Interval[] = [];
  const seen = new Set<number>();

  // 3. Candidate starts every slot step, in local wall-clock time.
  for (let offset = 0; offset <= windowLengthMin; offset += settings.slotStepMin) {
    const start = wallClockToUtc(addWallClockMinutes(opensWall, offset), zone);
    if (!start) continue; // 6. local time skipped by a clock change
    if (seen.has(start.toMillis())) continue;
    seen.add(start.toMillis());

    const end = start.plus({ minutes: Math.round(hours * 60) });
    // 5. The gig itself must fit inside the window; buffers may fall outside it.
    if (end > windowEnd) continue;
    // 4. Notice, then busy (buffers included).
    if (start < earliestStart) continue;
    const blocked = blockRangeFor({ start, end }, buffers);
    if (busyUtc.some((b) => overlaps(blocked, b))) continue;

    slots.push({ start, end });
  }

  return slots;
}

/**
 * Window boundary as an instant. A repeated local time uses its first
 * occurrence; a skipped one moves forward by the size of the gap, which is
 * the same elapsed time as the clock would have shown.
 */
function resolveBoundary(wall: WallClock, zone: string): DateTime {
  const exact = wallClockToUtc(wall, zone);
  if (exact) return exact;
  return DateTime.fromObject(wall, { zone }).toUTC();
}
