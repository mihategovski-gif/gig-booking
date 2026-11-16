// Luxon helpers. All timezone arithmetic goes through Luxon; nothing here does
// offset maths by hand beyond asking the zone for its offset.

import { DateTime, IANAZone } from "luxon";

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Parses "YYYY-MM-DD" strictly. Returns null for anything else or an impossible date. */
export function parseIsoDate(date: string): { year: number; month: number; day: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const dt = DateTime.fromISO(date, { zone: "utc" });
  if (!dt.isValid) return null;
  return { year: dt.year, month: dt.month, day: dt.day };
}

/** Parses "HH:MM" or "HH:MM:SS" (as Postgres returns `time`) into minutes after midnight. */
export function parseTimeOfDay(value: string): number {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) throw new Error(`Invalid time of day: ${value}`);
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) throw new Error(`Invalid time of day: ${value}`);
  return hours * 60 + minutes;
}

/**
 * Adds minutes to a wall-clock time as if the clock never changed
 * (2027-03-27 23:30 + 60 min = 2027-03-28 00:30), rolling over days and months.
 */
export function addWallClockMinutes(wall: WallClock, minutes: number): WallClock {
  const naive = DateTime.fromObject(wall, { zone: "utc" }).plus({ minutes });
  return { year: naive.year, month: naive.month, day: naive.day, hour: naive.hour, minute: naive.minute };
}

/**
 * Converts a local wall-clock time in `zone` to a UTC instant.
 *
 * - A time that does not exist (skipped by a spring-forward change) returns null.
 * - A time that occurs twice (repeated by a fall-back change) returns its first occurrence.
 */
export function wallClockToUtc(wall: WallClock, zone: string): DateTime | null {
  const tz = IANAZone.create(zone);
  if (!tz.isValid) throw new Error(`Invalid timezone: ${zone}`);

  // The wall-clock fields read as if they were UTC.
  const naiveMs = DateTime.fromObject(wall, { zone: "utc" }).toMillis();
  const day = 24 * 60 * 60 * 1000;

  // Every offset in force around this time; a clock change happens at most once a day here.
  const candidateOffsets = new Set([tz.offset(naiveMs - day), tz.offset(naiveMs), tz.offset(naiveMs + day)]);

  const matches: number[] = [];
  for (const offsetMin of candidateOffsets) {
    const instant = naiveMs - offsetMin * 60_000;
    if (tz.offset(instant) === offsetMin) matches.push(instant);
  }
  if (matches.length === 0) return null;
  return DateTime.fromMillis(Math.min(...matches), { zone: "utc" });
}

/** "20:00 – 00:00": local start and end times of a slot, from the real instants. */
export function formatSlotLabel(slot: { start: DateTime; end: DateTime }, zone: string): string {
  const start = slot.start.setZone(zone).toFormat("HH:mm");
  const end = slot.end.setZone(zone).toFormat("HH:mm");
  return `${start} – ${end}`;
}
