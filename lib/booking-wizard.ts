// Pure helpers for the booking wizard (plan section 9.2): what the public page
// may know about settings, the month grid and length options. No I/O; safe to
// import in the browser.
//
// There is no choice of act (piano only, plan section 1): every request is for
// the offered act, the first active act in settings order.

import { DateTime } from "luxon";
import type { AvailabilityConfig } from "./availability-service";

/** Length offered first when the visitor has not chosen one. */
export const PREFERRED_DEFAULT_HOURS = 4;

/**
 * The only settings the booking page receives. No calendar IDs, buffers,
 * busy times or anything else private.
 */
export interface PublicBookingConfig {
  /** The act every request is for; null when no act is active (nothing can be booked). */
  act: { id: string; name: string } | null;
  /** Allowed lengths in hours, ascending (for example 1, 1.5, ... 8). */
  hourOptions: number[];
  defaultHours: number;
  /** First and last bookable dates (YYYY-MM-DD, artist's timezone). */
  firstDate: string;
  lastDate: string;
  timezone: string;
}

/** The act the site offers: the first active act in settings order, or null if none is active. */
export function offeredAct<A extends { isActive: boolean; sortOrder: number }>(acts: A[]): A | null {
  return [...acts].filter((a) => a.isActive).sort((a, b) => a.sortOrder - b.sortOrder)[0] ?? null;
}

/** Allowed gig lengths from min to max in the length step. */
export function hourOptions(minHours: number, maxHours: number, stepMin: number): number[] {
  const minMinutes = Math.round(minHours * 60);
  const maxMinutes = Math.round(maxHours * 60);
  const options: number[] = [];
  for (let m = minMinutes; m <= maxMinutes; m += stepMin) options.push(m / 60);
  return options;
}

/** The option closest to the preferred default (the lower one on a tie). */
export function defaultHours(options: number[], preferred = PREFERRED_DEFAULT_HOURS): number {
  let best = options[0];
  for (const h of options) if (Math.abs(h - preferred) < Math.abs(best - preferred)) best = h;
  return best;
}

export function toPublicBookingConfig(
  config: AvailabilityConfig,
  locale: "mk" | "en",
  now: DateTime,
): PublicBookingConfig {
  const { settings } = config;
  const options = hourOptions(settings.minHours, settings.maxHours, settings.durationStepMin);
  const today = now.setZone(settings.timezone).startOf("day");
  const act = offeredAct(config.acts);
  return {
    act: act ? { id: act.id, name: locale === "mk" ? act.nameMk : act.nameEn } : null,
    hourOptions: options,
    defaultHours: defaultHours(options),
    // Minimum notice may push the first free slot later; the month view shows that.
    firstDate: today.toISODate()!,
    lastDate: today.plus({ days: settings.horizonDays }).toISODate()!,
    timezone: settings.timezone,
  };
}

/** "2026-11" plus `delta` months. */
export function addMonths(month: string, delta: number): string {
  return DateTime.fromISO(`${month}-01`, { zone: "utc" }).plus({ months: delta }).toFormat("yyyy-MM");
}

/**
 * Weeks of a month, Monday first. Each week has seven cells: an ISO date for
 * days of the month, null for padding before the 1st and after the last day.
 */
export function monthGrid(month: string): (string | null)[][] {
  const first = DateTime.fromISO(`${month}-01`, { zone: "utc" });
  const cells: (string | null)[] = Array.from({ length: first.weekday - 1 }, () => null);
  for (let d = first; d.month === first.month; d = d.plus({ days: 1 })) cells.push(d.toISODate()!);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
