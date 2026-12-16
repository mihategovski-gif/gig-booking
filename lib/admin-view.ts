// Display text for the admin screens (Macedonian, the artist's language).
// Pure: the pages pass in the bookings, settings and the current time.

import { DateTime } from "luxon";
import { createTranslator } from "next-intl";
import mk from "@/messages/mk.json";
import { adminBookingJson, type AdminBookingJson } from "./admin-api";
import type { AdminBooking } from "./admin-bookings";
import { bookingFormatter } from "./email-templates";
import type { Enquiry } from "./enquiries";
import { enquiryJson, type EnquiryJson } from "./enquiries-api";
import type { AdminReview } from "./reviews";
import { adminReviewJson, type AdminReviewJson } from "./reviews-api";
import type { Act } from "./types";

export const adminT = createTranslator({ locale: "mk", messages: mk, namespace: "Admin" });

/** "2 д 5 ч", "3 ч 20 мин", "45 мин". */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days) parts.push(adminT("duration.days", { n: days }));
  if (hours) parts.push(adminT("duration.hours", { n: hours }));
  if (!days && (minutes || !hours)) parts.push(adminT("duration.minutes", { n: minutes }));
  return parts.join(" ");
}

export interface BookingView extends AdminBookingJson {
  dateLabel: string;
  timeLabel: string;
  lengthLabel: string;
  actsLabel: string;
  statusLabel: string;
  receivedLabel: string;
  /** Pending only: "истекува за 2 д 5 ч", or "рокот помина". */
  expiryLabel: string | null;
  holdLive: boolean;
  /** The booking's history (section 24), oldest first, as lines for admin. */
  changeLines: string[];
  /** Local date (YYYY-MM-DD), start time (HH:mm) and length in hours, for the Change time form. */
  localDate: string;
  localStart: string;
  hours: number;
}

/** "Откажано", or who cancelled when it was the client (section 24). */
function statusLabel(b: AdminBooking): string {
  if (b.status === "cancelled" && b.cancelledBy === "client") {
    const last = b.changes.filter((c) => c.kind !== "reschedule").at(-1);
    return adminT(last?.kind === "withdraw" ? "status.withdrawnByClient" : "status.cancelledByClient");
  }
  return adminT(`status.${b.status}`);
}

/** One line per history entry: when, who, what; with the client's reason when there is one. */
function changeLines(b: AdminBooking, f: ReturnType<typeof bookingFormatter>): string[] {
  const at = (dt: DateTime) => `${f.dateLong(dt)}, ${f.time(dt)}`;
  const lines: string[] = [];
  for (const c of b.changes) {
    const values = { when: f.dateAtTime(c.createdAt), from: at(c.oldStart), to: c.newStart ? at(c.newStart) : "" };
    lines.push(adminT(`changes.${c.kind}_${c.actor}`, values));
    if (c.reason) lines.push(adminT("changes.reason", { reason: c.reason }));
  }
  return lines;
}

/** Bookings with a change by the client in the last `days` days, the latest change first (Gigs page). */
export function recentClientChanges(bookings: AdminBooking[], now: DateTime, days = 30): AdminBooking[] {
  const since = now.minus({ days });
  const latest = (b: AdminBooking) =>
    Math.max(0, ...b.changes.filter((c) => c.actor === "client" && c.createdAt >= since).map((c) => c.createdAt.toMillis()));
  return bookings.filter((b) => latest(b) > 0).sort((a, b) => latest(b) - latest(a));
}

export function bookingView(b: AdminBooking, ctx: { zone: string; acts: Pick<Act, "id" | "nameMk" | "nameEn">[] }, now: DateTime): BookingView {
  const f = bookingFormatter("mk", ctx);
  const holdLive = b.status === "pending" && b.expiresAt > now;
  const local = b.start.setZone(ctx.zone);
  return {
    ...adminBookingJson(b),
    dateLabel: f.dateLong(b.start),
    timeLabel: f.timeRange(b.start, b.end),
    lengthLabel: f.hours(b.start, b.end),
    actsLabel: f.acts(b.actIds),
    statusLabel: statusLabel(b),
    receivedLabel: f.dateAtTime(b.createdAt),
    changeLines: changeLines(b, f),
    expiryLabel:
      b.status !== "pending"
        ? null
        : holdLive
          ? adminT("requests.expiresIn", { time: formatDuration(b.expiresAt.toMillis() - now.toMillis()) })
          : adminT("requests.lapsed"),
    holdLive,
    localDate: local.toISODate()!,
    localStart: local.toFormat("HH:mm"),
    hours: Math.round((b.end.toMillis() - b.start.toMillis()) / 36_000) / 100,
  };
}

/** Requests page: pending first (live holds by expiry, then lapsed), then the rest of the last 60 days, newest first. */
export function splitRequests(bookings: AdminBooking[], now: DateTime) {
  const pending = bookings
    .filter((b) => b.status === "pending")
    .sort((a, b) => {
      const liveA = a.expiresAt > now ? 0 : 1;
      const liveB = b.expiresAt > now ? 0 : 1;
      return liveA - liveB || a.expiresAt.toMillis() - b.expiresAt.toMillis();
    });
  const since = now.minus({ days: 60 });
  const others = bookings
    .filter((b) => b.status !== "pending" && b.source === "web" && b.createdAt >= since)
    .sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
  return { pending, others };
}

/** Gigs page: accepted bookings, upcoming (soonest first) and past (latest first). */
export function splitGigs(bookings: AdminBooking[], now: DateTime) {
  const accepted = bookings.filter((b) => b.status === "accepted");
  return {
    upcoming: accepted.filter((b) => b.end > now).sort((a, b) => a.start.toMillis() - b.start.toMillis()),
    past: accepted.filter((b) => b.end <= now).sort((a, b) => b.start.toMillis() - a.start.toMillis()),
    syncFailed: bookings.filter((b) => b.calendarSyncFailed),
    /** Bookings whose Gigs calendar event was changed in Google (hourly job, task 3), soonest first. */
    mismatched: bookings.filter((b) => b.calendarMismatch).sort((a, b) => a.start.toMillis() - b.start.toMillis()),
  };
}

export interface ReviewView extends AdminReviewJson {
  statusLabel: string;
  gigLabel: string;
  actsLabel: string;
  receivedLabel: string;
}

/** One review for the admin Reviews page. */
export function reviewView(r: AdminReview, ctx: { zone: string; acts: Pick<Act, "id" | "nameMk" | "nameEn">[] }): ReviewView {
  const f = bookingFormatter("mk", ctx);
  return {
    ...adminReviewJson(r),
    statusLabel: adminT(`reviews.status.${r.status}`),
    gigLabel: `${f.dateLong(r.start)}, ${f.timeRange(r.start, r.end)}`,
    actsLabel: f.acts(r.actIds),
    receivedLabel: f.dateAtTime(r.createdAt),
  };
}

export interface EnquiryView extends EnquiryJson {
  statusLabel: string;
  desiredDateLabel: string;
  lengthLabel: string | null;
  actsLabel: string | null;
  receivedLabel: string;
  localeLabel: string;
}

/** One enquiry for the admin Enquiries page. */
export function enquiryView(e: Enquiry, ctx: { zone: string; acts: Pick<Act, "id" | "nameMk" | "nameEn">[] }): EnquiryView {
  const f = bookingFormatter("mk", ctx);
  return {
    ...enquiryJson(e),
    statusLabel: adminT(`enquiries.status.${e.status}`),
    desiredDateLabel: f.dateLong(DateTime.fromISO(e.desiredDate, { zone: ctx.zone })),
    lengthLabel: e.hours != null ? f.hoursValue(e.hours) : null,
    actsLabel: e.actIds.length > 0 ? f.acts(e.actIds) : null,
    receivedLabel: f.dateAtTime(e.createdAt),
    localeLabel: adminT(e.locale === "en" ? "enquiries.localeEn" : "enquiries.localeMk"),
  };
}
