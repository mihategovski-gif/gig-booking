// The hourly job (plan section 12), called by POST /api/cron/hourly.
//
// Tasks 1 to 6:
//   1. expire pending bookings whose hold has lapsed: delete their Gigs
//      calendar events and email the clients,
//   2. retry calendar writes that failed (and finish ones a stopped server
//      left half done),
//   3. compare the app's events on the Gigs calendar with their bookings and
//      flag mismatches in admin (never copying changes back from Google),
//   4. email review requests: accepted gigs with an email address that ended
//      at least 24 hours ago and have had no request yet (section 11, step 1),
//   5. delete declined, expired and cancelled bookings whose gig is more than
//      `retention_months` (default 12) in the past. Accepted bookings are kept,
//   6. delete closed enquiries received more than `enquiry_retention_months`
//      (default 12) ago. New and answered enquiries are kept.
//
// Safe to run twice: each task only acts on what is still to do, and changes
// nothing when there is nothing to do. Two runs never overlap: a run first
// takes a lease in the database (job_runs, migration 0006).
//
// A failing task is reported and does not stop the others. Every dependency is
// injected so the integration tests use the test database, a fake calendar and
// a fake mailbox. The report holds counts and booking codes only, never names,
// emails or phone numbers.

import { DateTime } from "luxon";
import type { AdminBooking, CalendarMismatch } from "./admin-bookings";
import type { AvailabilityConfig, CalendarHealth } from "./availability-service";
import { createBookingEffects, type EffectsStore } from "./booking-effects";
import { toCalendarError, type AppEvent, type CalendarWriter, type GigsEventLister } from "./calendar";
import { describeEmailFailure, type EmailSender } from "./email";
import { reviewRequestEmail } from "./email-templates";
import { generateReviewToken, hashReviewToken, REVIEW_REQUEST_DELAY_HOURS, reviewLinkExpiresAt, reviewPath } from "./reviews";

export const JOB_NAME = "hourly";
/** A run that crashed stops blocking the next one after this long. */
export const JOB_LEASE_SECONDS = 300;
/**
 * At most this many bookings per task and run, so a run stays well inside the
 * host's time limit. Anything left is picked up by the next run.
 */
export const MAX_PER_TASK = 25;
/** Google calls at the same time during the calendar retry. */
const CALENDAR_CONCURRENCY = 4;
/** Emails at the same time during the review requests. */
const EMAIL_CONCURRENCY = 4;
/** Rate-limit windows are kept this long (the longest window is one hour), then deleted. */
export const RATE_LIMIT_KEEP_HOURS = 24;

export type MismatchInput = Omit<CalendarMismatch, "detectedAt">;

export interface CronStore extends EffectsStore {
  /** Takes the job's lease; returns a run id, or null while another run holds it. */
  startJob(name: string, leaseSeconds: number): Promise<string | null>;
  /** Releases the lease (if still this run's) and stores the report. */
  finishJob(name: string, runId: string, report: JobReport): Promise<void>;
  /** expire_lapsed_bookings (migration 0006): ids of the bookings it marked expired. */
  expireLapsed(limit: number): Promise<string[]>;
  /** bookings_needing_calendar_sync (migration 0006). */
  needingCalendarSync(now: DateTime, limit: number): Promise<string[]>;
  getAdminBookings(ids: string[]): Promise<AdminBooking[]>;
  /** Pending and accepted bookings that are not over yet, and every booking with a mismatch on record. */
  compareCandidates(now: DateTime): Promise<AdminBooking[]>;
  setCalendarMismatch(id: string, mismatch: CalendarMismatch | null): Promise<void>;
  /**
   * Task 4: accepted bookings with an email, no review request yet, that ended
   * at or before `endedBefore` and after `endedAfter` (an older gig's link
   * would already have stopped working). Oldest first.
   */
  reviewRequestCandidates(endedBefore: DateTime, endedAfter: DateTime, limit: number): Promise<string[]>;
  /** Stores the token hash and the request time, only if the booking is still accepted and has had no request. */
  claimReviewRequest(id: string, tokenHash: string, now: DateTime): Promise<boolean>;
  /** Undoes a claim whose email could not be sent, so the next run tries again. */
  releaseReviewRequest(id: string, tokenHash: string): Promise<void>;
  /** Deletes declined, expired and cancelled bookings that ended before `cutoff`; returns their codes. */
  deleteFinishedBefore(cutoff: DateTime): Promise<string[]>;
  /** Task 6: deletes closed enquiries received before `cutoff`; returns how many. */
  deleteClosedEnquiriesBefore(cutoff: DateTime): Promise<number>;
  /** Housekeeping: deletes rate-limit windows that started before `before` (migration 0013); returns how many. */
  pruneRateLimits(before: DateTime): Promise<number>;
}

export type TaskResult<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface JobReport {
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  /** Task 1. */
  expire: TaskResult<{ expired: string[]; more: boolean }>;
  /** Task 2. */
  calendarRetry: TaskResult<{ fixed: string[]; stillFailing: string[]; more: boolean }>;
  /** Task 3. */
  calendarCompare: TaskResult<
    | { skipped: "gigs_calendar_not_set" }
    | {
        checkedBookings: number;
        checkedEvents: number;
        flagged: { code: string; kind: CalendarMismatch["kind"] }[];
        cleared: string[];
        stillFlagged: number;
        /** App events whose booking no longer exists (left alone). */
        unknownEvents: number;
      }
  >;
  /** Task 4. */
  reviewRequests: TaskResult<{ sent: string[]; failed: string[]; more: boolean }>;
  /** Task 5. */
  retention: TaskResult<{ deleted: string[]; cutoff: string }>;
  /** Task 6. Enquiries have no code, so only the number is reported. */
  enquiryRetention: TaskResult<{ deleted: number; cutoff: string }>;
  /** Housekeeping (milestone 14): old rate-limit windows deleted. */
  rateLimits: TaskResult<{ deleted: number }>;
}

export type JobOutcome = { status: "done"; report: JobReport } | { status: "already_running" };

export interface HourlyJobDeps {
  store: CronStore;
  calendar: CalendarWriter;
  events: GigsEventLister;
  loadConfig(): Promise<AvailabilityConfig>;
  sendEmail: EmailSender;
  /** Public base URL, no trailing slash. */
  appUrl: string;
  /** Told when Google refuses the Gigs calendar (banner and daily email, section 7.4). */
  health?: CalendarHealth;
  now?: () => DateTime;
  log?: (line: string) => void;
}

const iso = (dt: DateTime) => dt.toUTC().toISO({ suppressMilliseconds: true })!;

function errorText(error: unknown): string {
  if (error && typeof error === "object" && "kind" in error && typeof (error as { kind: unknown }).kind === "string") {
    return `calendar: ${(error as { kind: string }).kind}`;
  }
  return error instanceof Error ? error.message.slice(0, 200) : "unknown error";
}

/** Runs `fn` over `items`, at most `limit` at a time, keeping the order of results. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

const isActive = (b: Pick<AdminBooking, "status">) => b.status === "pending" || b.status === "accepted";

/**
 * Task 3, pure: what is wrong with each booking's Gigs calendar event.
 * Returns booking id -> mismatch, for the bookings that have one, and the
 * number of app events whose booking is not in `bookings`.
 *
 * - An active booking (pending or accepted, not over) whose event is gone or
 *   deleted in Google: "missing". Its start or end differs: "moved".
 * - An app event for a booking that should not have it (a second copy, or an
 *   event left for a finished request the booking no longer points to): "extra".
 * - Bookings whose last calendar write failed are skipped: task 2 retries them.
 * - An active booking that does not point at any event yet is skipped: its
 *   event may be being written right now (Google has it, the id is not saved
 *   yet). If the write never finishes, task 2 writes it after 10 minutes and
 *   any copy left over is then flagged "extra".
 */
export function findMismatches(
  bookings: AdminBooking[],
  events: AppEvent[],
  now: DateTime,
): { mismatches: Map<string, MismatchInput>; unknownEvents: number } {
  const mismatches = new Map<string, MismatchInput>();
  const eventsById = new Map(events.map((e) => [e.id, e]));
  const live = (e: AppEvent) => e.status !== "cancelled";

  for (const b of bookings) {
    if (b.calendarSyncFailed || !isActive(b) || b.end <= now || !b.googleEventId) continue;
    const e = eventsById.get(b.googleEventId);
    if (!e || !live(e)) {
      mismatches.set(b.id, { kind: "missing", eventStart: null, eventEnd: null });
    } else if (!e.start || !e.end || e.start.toMillis() !== b.start.toMillis() || e.end.toMillis() !== b.end.toMillis()) {
      mismatches.set(b.id, { kind: "moved", eventStart: e.start, eventEnd: e.end });
    }
  }

  const byId = new Map(bookings.map((b) => [b.id, b]));
  let unknownEvents = 0;
  for (const e of events) {
    if (!live(e)) continue;
    const b = byId.get(e.bookingId);
    if (!b) {
      unknownEvents++;
      continue;
    }
    // Its own event, or one task 2 is about to delete or rewrite.
    if (b.googleEventId === e.id || b.calendarSyncFailed) continue;
    // Being written right now: the event exists, its id is not saved yet.
    if (isActive(b) && !b.googleEventId) continue;
    if (!mismatches.has(b.id)) mismatches.set(b.id, { kind: "extra", eventStart: null, eventEnd: null });
  }
  return { mismatches, unknownEvents };
}

/** Whether a stored mismatch already says the same (the detection time does not count). */
export function sameMismatch(stored: CalendarMismatch | null, wanted: MismatchInput | null): boolean {
  if (!stored || !wanted) return !stored && !wanted;
  const ms = (dt: DateTime | null) => (dt ? dt.toMillis() : null);
  return stored.kind === wanted.kind && ms(stored.eventStart) === ms(wanted.eventStart) && ms(stored.eventEnd) === ms(wanted.eventEnd);
}

export function createHourlyJob(deps: HourlyJobDeps) {
  const now = deps.now ?? (() => DateTime.utc());
  const log = deps.log ?? ((line: string) => console.error(line));
  const { store } = deps;
  const effects = createBookingEffects({ store, calendar: deps.calendar, sendEmail: deps.sendEmail, appUrl: deps.appUrl, log });

  async function task<T>(name: string, fn: () => Promise<T>): Promise<TaskResult<T>> {
    try {
      return { ok: true, ...(await fn()) };
    } catch (error) {
      log(`hourly job: ${name} failed (${errorText(error)})`);
      return { ok: false, error: errorText(error) };
    }
  }

  /** Task 1. */
  async function expire(config: AvailabilityConfig) {
    const ids = await store.expireLapsed(MAX_PER_TASK);
    const expired = await store.getBookings(ids);
    // Never throws: a failed event delete sets calendar_sync_failed (task 2), a failed email is logged.
    await Promise.all(expired.map((b) => effects.afterExpiry(b, config)));
    return { expired: expired.map((b) => b.code).sort(), more: ids.length >= MAX_PER_TASK };
  }

  /** Task 2: make the booking's Gigs calendar event match its status. Returns whether it now does. */
  async function syncOne(b: AdminBooking, config: AvailabilityConfig, at: DateTime): Promise<boolean> {
    if (isActive(b)) {
      // A gig that is over needs no new event (as for manual gigs, section 19).
      if (!b.googleEventId && b.end <= at) {
        await store.setCalendarEvent(b.id, null);
        return true;
      }
      return effects.writeEvent(b, config, b.status === "accepted");
    }
    if (b.googleEventId) return effects.removeEvent(b, config);
    await store.setCalendarEvent(b.id, null);
    return true;
  }

  async function retryCalendar(config: AvailabilityConfig, at: DateTime) {
    const ids = await store.needingCalendarSync(at, MAX_PER_TASK);
    const bookings = await store.getAdminBookings(ids);
    const results = await mapLimit(bookings, CALENDAR_CONCURRENCY, (b) => syncOne(b, config, at).catch(() => false));
    return {
      fixed: bookings.filter((_, i) => results[i]).map((b) => b.code).sort(),
      stillFailing: bookings.filter((_, i) => !results[i]).map((b) => b.code).sort(),
      more: ids.length >= MAX_PER_TASK,
    };
  }

  /** Task 3. */
  async function compareCalendar(config: AvailabilityConfig, at: DateTime) {
    const gigsId = config.settings.gigsCalendarId?.trim();
    if (!gigsId) return { skipped: "gigs_calendar_not_set" as const };

    const candidates = await store.compareCandidates(at);
    let rangeEnd = at.plus({ days: config.settings.horizonDays + 2 });
    for (const b of candidates) if (isActive(b) && b.end.plus({ days: 1 }) > rangeEnd) rangeEnd = b.end.plus({ days: 1 });

    let events: AppEvent[];
    try {
      events = await deps.events.listAppEvents(gigsId, { start: at, end: rangeEnd }, config.settings.timezone);
    } catch (error) {
      const calendarError = toCalendarError(error, gigsId);
      await deps.health?.failed(calendarError, config.settings);
      throw calendarError;
    }

    const byId = new Map(candidates.map((b) => [b.id, b]));
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const otherIds = [...new Set(events.map((e) => e.bookingId))].filter((id) => !byId.has(id) && UUID.test(id));
    if (otherIds.length > 0) for (const b of await store.getAdminBookings(otherIds)) byId.set(b.id, b);

    const bookings = [...byId.values()];
    const { mismatches, unknownEvents } = findMismatches(bookings, events, at);
    const flagged: { code: string; kind: CalendarMismatch["kind"] }[] = [];
    const cleared: string[] = [];
    let stillFlagged = 0;
    for (const b of bookings) {
      const wanted = mismatches.get(b.id) ?? null;
      if (sameMismatch(b.calendarMismatch, wanted)) {
        if (wanted) stillFlagged++;
        continue;
      }
      await store.setCalendarMismatch(b.id, wanted ? { ...wanted, detectedAt: at } : null);
      if (wanted) flagged.push({ code: b.code, kind: wanted.kind });
      else cleared.push(b.code);
    }
    return {
      checkedBookings: bookings.filter((b) => isActive(b) && b.end > at).length,
      checkedEvents: events.filter((e) => e.status !== "cancelled").length,
      flagged: flagged.sort((a, b) => a.code.localeCompare(b.code)),
      cleared: cleared.sort(),
      stillFlagged,
      unknownEvents,
    };
  }

  /**
   * Task 4. Each booking is claimed first (token hash and request time saved
   * only if it has had no request yet), then emailed. When the email cannot be
   * sent the claim is undone, so the next run tries again with a new link.
   */
  async function reviewRequests(config: AvailabilityConfig, at: DateTime) {
    const ids = await store.reviewRequestCandidates(
      at.minus({ hours: REVIEW_REQUEST_DELAY_HOURS }),
      at.minus({ days: config.settings.reviewLinkDays }),
      MAX_PER_TASK,
    );
    const bookings = await store.getBookings(ids);
    const ctx = effects.templateContext(config);
    const results = await mapLimit(bookings, EMAIL_CONCURRENCY, async (b): Promise<"sent" | "failed" | "skipped"> => {
      if (!b.email) return "skipped";
      const token = generateReviewToken();
      const hash = hashReviewToken(token);
      if (!(await store.claimReviewRequest(b.id, hash, at))) return "skipped";
      const content = reviewRequestEmail(b, ctx, {
        url: `${deps.appUrl}${reviewPath(b.locale, token)}`,
        validUntil: reviewLinkExpiresAt(b.end, config.settings.reviewLinkDays),
      });
      try {
        await deps.sendEmail({ to: b.email, ...content, idempotencyKey: `booking-${b.id}-review-${hash.slice(0, 16)}` });
        return "sent";
      } catch (error) {
        log(`booking ${b.code}: ${describeEmailFailure("client: review request", error)}`);
        await store.releaseReviewRequest(b.id, hash).catch(() => log(`booking ${b.code}: could not undo the review request`));
        return "failed";
      }
    });
    const pick = (kind: string) => bookings.filter((_, i) => results[i] === kind).map((b) => b.code).sort();
    return { sent: pick("sent"), failed: pick("failed"), more: ids.length >= MAX_PER_TASK };
  }

  /** Task 5. */
  async function retention(config: AvailabilityConfig, at: DateTime) {
    const cutoff = at.minus({ months: config.settings.retentionMonths });
    const deleted = await store.deleteFinishedBefore(cutoff);
    return { deleted: deleted.sort(), cutoff: iso(cutoff) };
  }

  /** Task 6. */
  async function enquiryRetention(config: AvailabilityConfig, at: DateTime) {
    const cutoff = at.minus({ months: config.settings.enquiryRetentionMonths });
    return { deleted: await store.deleteClosedEnquiriesBefore(cutoff), cutoff: iso(cutoff) };
  }

  return {
    async run(): Promise<JobOutcome> {
      const runId = await store.startJob(JOB_NAME, JOB_LEASE_SECONDS);
      if (!runId) return { status: "already_running" };

      const started = now();
      let report: JobReport;
      try {
        report = await runTasks(started);
      } catch (error) {
        // The tasks catch their own errors; this is a safety net so the lease is always released.
        log(`hourly job: stopped unexpectedly (${errorText(error)})`);
        report = failedReport(started, now());
      }
      await store.finishJob(JOB_NAME, runId, report).catch(() => log("hourly job: could not store the report"));
      log(`hourly job: ${summary(report)}`);
      return { status: "done", report };
    },
  };

  async function runTasks(started: DateTime): Promise<JobReport> {
    let config: AvailabilityConfig | null = null;
    let configError = "";
    try {
      config = await deps.loadConfig();
    } catch (error) {
      configError = `settings: ${errorText(error)}`;
      log(`hourly job: could not read the settings (${errorText(error)})`);
    }
    const run = <T>(name: string, fn: (c: AvailabilityConfig) => Promise<T>) =>
      config ? task(name, () => fn(config)) : Promise.resolve({ ok: false as const, error: configError });

    // In order: expiring first lets task 2 finish what expiry could not,
    // and task 3 then sees the calendar after both.
    const expireResult = await run("expire", (c) => expire(c));
    const retryResult = await run("calendar retry", (c) => retryCalendar(c, now()));
    const compareResult = await run("calendar compare", (c) => compareCalendar(c, now()));
    const reviewResult = await run("review requests", (c) => reviewRequests(c, now()));
    const retentionResult = await run("retention", (c) => retention(c, now()));
    const enquiryResult = await run("enquiry retention", (c) => enquiryRetention(c, now()));
    // Needs no settings, so it runs even when they cannot be read.
    const rateLimitResult = await task("rate limits", async () => ({
      deleted: await store.pruneRateLimits(now().minus({ hours: RATE_LIMIT_KEEP_HOURS })),
    }));
    return {
      startedAt: iso(started),
      finishedAt: iso(now()),
      ok: [expireResult, retryResult, compareResult, reviewResult, retentionResult, enquiryResult, rateLimitResult].every((r) => r.ok),
      expire: expireResult,
      calendarRetry: retryResult,
      calendarCompare: compareResult,
      reviewRequests: reviewResult,
      retention: retentionResult,
      enquiryRetention: enquiryResult,
      rateLimits: rateLimitResult,
    };
  }
}

function failedReport(started: DateTime, finished: DateTime): JobReport {
  const failed = { ok: false as const, error: "job stopped unexpectedly" };
  return {
    startedAt: iso(started),
    finishedAt: iso(finished),
    ok: false,
    expire: failed,
    calendarRetry: failed,
    calendarCompare: failed,
    reviewRequests: failed,
    retention: failed,
    enquiryRetention: failed,
    rateLimits: failed,
  };
}

/** One log line, counts only. */
export function summary(r: JobReport): string {
  const part = <T>(name: string, t: TaskResult<T>, text: (v: T) => string) => `${name} ${t.ok ? text(t as T) : `FAILED (${t.error})`}`;
  const ms = DateTime.fromISO(r.finishedAt).toMillis() - DateTime.fromISO(r.startedAt).toMillis();
  return [
    part("expired", r.expire, (v) => `${v.expired.length}`),
    part("calendar retried", r.calendarRetry, (v) => `${v.fixed.length} fixed, ${v.stillFailing.length} still failing`),
    part("calendar compared", r.calendarCompare, (v) =>
      "skipped" in v ? "skipped (no Gigs calendar)" : `${v.flagged.length} flagged, ${v.cleared.length} cleared, ${v.stillFlagged} still flagged`,
    ),
    part("review requests", r.reviewRequests, (v) => `${v.sent.length} sent, ${v.failed.length} failed`),
    part("deleted", r.retention, (v) => `${v.deleted.length}`),
    part("closed enquiries deleted", r.enquiryRetention, (v) => `${v.deleted}`),
    part("rate-limit windows deleted", r.rateLimits, (v) => `${v.deleted}`),
  ].join("; ") + ` (${ms} ms)`;
}

export type HourlyJob = ReturnType<typeof createHourlyJob>;
