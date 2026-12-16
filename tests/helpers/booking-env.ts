// A booking service wired to the integration-test database (never DATABASE_URL),
// a fake Google Calendar and a fake mailbox. The database part runs the real
// migrations, including create_booking_request (0003).
import path from "node:path";
import { DateTime } from "luxon";
import type { Interval } from "@/lib/availability";
import { createAdminBookingService, type AdminBookingStore } from "@/lib/admin-bookings";
import { updateSettingsArgs, type SettingsStore } from "@/lib/admin-settings";
import { createAvailabilityService, type AvailabilityData, type StoredBooking } from "@/lib/availability-service";
import { createCalendarHealth, type CalendarStatusStore } from "@/lib/calendar-health";
import { createBookingService, type BookingStore } from "@/lib/bookings";
import { createBlockService, type BlockStore } from "@/lib/blocks";
import { createEnquiryService, type EnquiryStore } from "@/lib/enquiries";
import {
  BOOKING_ID_PROPERTY,
  CalendarError,
  type AppEvent,
  type BookingEventInput,
  type CalendarReader,
  type CalendarWriter,
  type GigsEventLister,
} from "@/lib/calendar";
import { createHourlyJob, type CronStore } from "@/lib/cron";
import {
  calendarMismatchJson,
  createBookingRequestArgs,
  createManualGigArgs,
  mapBlockRow,
  mapOverlappingBookingRow,
  parseManualGigResult,
  mapActRow,
  mapAdminBookingRow,
  mapAdminReviewRow,
  mapCalendarStatusRow,
  mapEnquiryRow,
  mapPublicReviewRow,
  mapReviewLinkRow,
  mapReviewStatsRow,
  parseChangeTimeResult,
  parseSubmitReviewResult,
  mapBookableHoursRow,
  mapBookingDetailsRow,
  mapSettingsRow,
  parseInsertResult,
  parseTstzRange,
  mapClientBookingRow,
  parseClientCancelResult,
  parseClientRescheduleResult,
} from "@/lib/db-mappers";
import { createClientChangeService, type ClientChangeStore } from "@/lib/client-changes";
import type { EmailMessage } from "@/lib/email";
import { createReviewService, type PublicReviewStore, type ReviewStore } from "@/lib/reviews";
import { migrate, type SqlClient } from "../../scripts/db/migrator";
import type { TestDb } from "./test-db";

export const GIGS_CALENDAR = "gigs@group.calendar.google.com";
export const BLOCKING_CALENDAR = "artist@example.com";
export const ADMIN_EMAIL = "artist@example.test";
export const APP_URL = "https://booking.example.test";
export const SERVICE_ACCOUNT = "booking-site@project.iam.gserviceaccount.com";

const MIGRATIONS = path.join(process.cwd(), "supabase", "migrations");

/** Timestamps come back as Date (PGlite) or strings (node-postgres). */
const toUtc = (v: unknown) =>
  v instanceof Date ? DateTime.fromJSDate(v).toUTC() : DateTime.fromISO(String(v).replace(" ", "T"), { setZone: true }).toUTC();

export function sqlAvailabilityData(db: SqlClient): AvailabilityData {
  const range = (r: Interval) => `[${r.start.toUTC().toISO()},${r.end.toUTC().toISO()})`;
  return {
    async loadConfig() {
      const [s, h, a] = await Promise.all([
        db.query("select * from settings where id"),
        db.query("select weekday, opens_at::text as opens_at, closes_at::text as closes_at, is_closed from bookable_hours order by weekday"),
        db.query("select * from acts order by sort_order"),
      ]);
      return { settings: mapSettingsRow(s.rows[0]), bookableHours: h.rows.map(mapBookableHoursRow), acts: a.rows.map(mapActRow) };
    },
    async loadBookings(r) {
      const { rows } = await db.query<{ id: string; status: StoredBooking["status"]; expires_at: unknown; block_range: string }>(
        `select id::text as id, status, expires_at, block_range::text as block_range from bookings
          where status in ('pending', 'accepted') and block_range && $1::tstzrange`,
        [range(r)],
      );
      return rows.map((row) => ({ id: row.id, status: row.status, expiresAt: toUtc(row.expires_at), blockRange: parseTstzRange(row.block_range) }));
    },
    async loadBlockedPeriods(r) {
      const { rows } = await db.query<{ starts_at: unknown; ends_at: unknown }>(
        "select starts_at, ends_at from blocked_periods where tstzrange(starts_at, ends_at) && $1::tstzrange",
        [range(r)],
      );
      return rows.map((row) => ({ start: toUtc(row.starts_at), end: toUtc(row.ends_at) }));
    },
  };
}

export function sqlBookingStore(db: SqlClient): BookingStore {
  return {
    async insertRequest(row) {
      const a = createBookingRequestArgs(row);
      const { rows } = await db.query<{ r: unknown }>(
        `select create_booking_request($1, $2, $3, $4::tstzrange, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::text[]) as r`,
        [
          a.p_code, a.p_starts_at, a.p_ends_at, a.p_block_range, a.p_expires_at, a.p_client_name, a.p_email, a.p_phone,
          a.p_event_type, a.p_venue_name, a.p_venue_address, a.p_guests, a.p_notes, a.p_locale, a.p_act_ids,
        ],
      );
      return parseInsertResult(rows[0].r);
    },
    async getBookings(ids) {
      if (ids.length === 0) return [];
      const { rows } = await db.query<Record<string, unknown>>(
        `select b.*, coalesce((select array_agg(act_id order by act_id) from booking_acts where booking_id = b.id), '{}') as act_ids
           from bookings b where b.id = any($1::uuid[])`,
        [ids],
      );
      return rows.map((row) => mapBookingDetailsRow(row, row.act_ids as string[]));
    },
    async setCalendarEvent(id, eventId) {
      await db.query("update bookings set google_event_id = $2, calendar_sync_failed = false, calendar_mismatch = null where id = $1", [id, eventId]);
    },
    async markCalendarSyncFailed(id) {
      await db.query("update bookings set calendar_sync_failed = true where id = $1", [id]);
    },
    async findRecentDuplicate({ email, startsAt, endsAt, createdAfter }) {
      const { rows } = await db.query<{ code: string }>(
        `select code from bookings
          where status = 'pending' and lower(email) = lower($1) and starts_at = $2 and ends_at = $3 and created_at > $4
          order by created_at limit 1`,
        [email, startsAt.toUTC().toISO(), endsAt.toUTC().toISO(), createdAfter.toUTC().toISO()],
      );
      return rows[0]?.code ?? null;
    },
  };
}

/** A booking's history as json, like Supabase's nested select of booking_changes. */
const CHANGES_JSON = `(select coalesce(json_agg(json_build_object(
           'actor', c.actor, 'kind', c.kind, 'old_starts_at', c.old_starts_at, 'new_starts_at', c.new_starts_at,
           'reason', c.reason, 'created_at', c.created_at) order by c.created_at), '[]'::json)
         from booking_changes c where c.booking_id = b.id) as booking_changes`;

const ADMIN_SELECT = `select b.*, b.block_range::text as block_range,
         coalesce((select array_agg(act_id order by act_id) from booking_acts where booking_id = b.id), '{}') as act_ids,
         ${CHANGES_JSON}
    from bookings b`;

/** The admin store of lib/admin-data.ts, on the test database. */
export function sqlAdminBookingStore(db: SqlClient): AdminBookingStore {
  const base = sqlBookingStore(db);
  const toBooking = (row: Record<string, unknown>) => mapAdminBookingRow(row, row.act_ids as string[]);
  return {
    getBookings: base.getBookings,
    setCalendarEvent: base.setCalendarEvent,
    markCalendarSyncFailed: base.markCalendarSyncFailed,
    async list(statuses) {
      const { rows } = statuses
        ? await db.query<Record<string, unknown>>(`${ADMIN_SELECT} where b.status::text = any($1::text[]) order by b.starts_at`, [statuses])
        : await db.query<Record<string, unknown>>(`${ADMIN_SELECT} order by b.starts_at`);
      return rows.map(toBooking);
    },
    async get(id) {
      const { rows } = await db.query<Record<string, unknown>>(`${ADMIN_SELECT} where b.id = $1`, [id]);
      return rows[0] ? toBooking(rows[0]) : null;
    },
    async decide(id, input) {
      const at = input.now.toUTC().toISO();
      const { rows } = await db.query(
        `update bookings
            set status = $2::booking_status, artist_message = $3,
                decided_at = case when $4 then $5::timestamptz else decided_at end,
                cancelled_by = coalesce($8, cancelled_by)
          where id = $1 and status::text = any($6::text[])
            and (not $7 or (expires_at > $5::timestamptz and starts_at > $5::timestamptz))
          returning id`,
        [id, input.to, input.message, input.setDecidedAt, at, input.from, input.requireLiveHold, input.cancelledBy ?? null],
      );
      return rows.length === 1;
    },
    async changeTime(id, start, end, blockRange) {
      const { rows } = await db.query<{ r: unknown }>("select change_booking_time($1, $2, $3, $4::tstzrange) as r", [
        id,
        start.toUTC().toISO(),
        end.toUTC().toISO(),
        `[${blockRange.start.toUTC().toISO()},${blockRange.end.toUTC().toISO()})`,
      ]);
      return parseChangeTimeResult(rows[0].r);
    },
    async insertManualGig(row) {
      const a = createManualGigArgs(row);
      const { rows } = await db.query<{ r: unknown }>(
        `select create_manual_gig($1, $2, $3, $4::tstzrange, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::text[]) as r`,
        [
          a.p_code, a.p_starts_at, a.p_ends_at, a.p_block_range, a.p_client_name, a.p_email, a.p_phone,
          a.p_event_type, a.p_venue_name, a.p_venue_address, a.p_guests, a.p_notes, a.p_locale, a.p_act_ids,
        ],
      );
      return parseManualGigResult(rows[0].r);
    },
    async findActiveClash(range, now) {
      const { rows } = await db.query<{ code: string }>(
        `select code from bookings
          where block_range && $1::tstzrange
            and (status = 'accepted' or (status = 'pending' and expires_at > $2))
          order by starts_at limit 1`,
        [`[${range.start.toUTC().toISO()},${range.end.toUTC().toISO()})`, now.toUTC().toISO()],
      );
      return rows[0]?.code ?? null;
    },
  };
}

/** The client-change store of lib/client-changes-data.ts, on the test database. */
export function sqlClientChangeStore(db: SqlClient): ClientChangeStore {
  const base = sqlBookingStore(db);
  const iso = (dt: DateTime) => dt.toUTC().toISO();
  return {
    getBookings: base.getBookings,
    setCalendarEvent: base.setCalendarEvent,
    markCalendarSyncFailed: base.markCalendarSyncFailed,
    async getByCode(code) {
      const { rows } = await db.query<Record<string, unknown>>(
        `select b.*, coalesce((select array_agg(act_id order by act_id) from booking_acts where booking_id = b.id), '{}') as act_ids,
                ${CHANGES_JSON}
           from bookings b where b.code = $1`,
        [code],
      );
      return rows[0] ? mapClientBookingRow(rows[0], rows[0].act_ids as string[]) : null;
    },
    async issueToken(id, hash, expiresAt, notBefore) {
      const { rows } = await db.query<{ r: boolean }>("select issue_manage_token($1, $2, $3, $4) as r", [id, hash, iso(expiresAt), iso(notBefore)]);
      return rows[0].r === true;
    },
    async cancel(id, hash, reason, now) {
      const { rows } = await db.query<{ r: unknown }>("select client_cancel_booking($1, $2, $3, $4) as r", [id, hash, reason, iso(now)]);
      return parseClientCancelResult(rows[0].r);
    },
    async reschedule(id, hash, start, end, blockRange, now) {
      const { rows } = await db.query<{ r: unknown }>("select client_reschedule_booking($1, $2, $3, $4, $5::tstzrange, $6) as r", [
        id,
        hash,
        iso(start),
        iso(end),
        `[${iso(blockRange.start)},${iso(blockRange.end)})`,
        iso(now),
      ]);
      return parseClientRescheduleResult(rows[0].r);
    },
  };
}

/** The blocked-period store of lib/admin-data.ts, on the test database. */
export function sqlBlockStore(db: SqlClient): BlockStore {
  const lit = (r: Interval) => `[${r.start.toUTC().toISO()},${r.end.toUTC().toISO()})`;
  return {
    async listCurrent(now) {
      const { rows } = await db.query<Record<string, unknown>>("select * from blocked_periods where ends_at > $1 order by starts_at", [now.toUTC().toISO()]);
      return rows.map(mapBlockRow);
    },
    async get(id) {
      const { rows } = await db.query<Record<string, unknown>>("select * from blocked_periods where id = $1", [id]);
      return rows[0] ? mapBlockRow(rows[0]) : null;
    },
    async insert(range, note) {
      const { rows } = await db.query<Record<string, unknown>>(
        "insert into blocked_periods (starts_at, ends_at, note) values ($1, $2, $3) returning *",
        [range.start.toUTC().toISO(), range.end.toUTC().toISO(), note],
      );
      return mapBlockRow(rows[0]);
    },
    async update(id, range, note) {
      const { rows } = await db.query<Record<string, unknown>>(
        "update blocked_periods set starts_at = $2, ends_at = $3, note = $4 where id = $1 returning *",
        [id, range.start.toUTC().toISO(), range.end.toUTC().toISO(), note],
      );
      return rows[0] ? mapBlockRow(rows[0]) : null;
    },
    async delete(id) {
      const { rows } = await db.query("delete from blocked_periods where id = $1 returning id", [id]);
      return rows.length === 1;
    },
    async activeBookingsOverlapping(range, now) {
      const { rows } = await db.query<Record<string, unknown>>(
        `${ADMIN_SELECT}
          where b.block_range && $1::tstzrange
            and (b.status = 'accepted' or (b.status = 'pending' and b.expires_at > $2))
          order by b.starts_at`,
        [lit(range), now.toUTC().toISO()],
      );
      return rows.map((row) => mapOverlappingBookingRow(row, row.act_ids as string[]));
    },
  };
}

const ENQUIRY_SELECT = `select e.*, e.desired_date::text as desired_date, e.preferred_start::text as preferred_start,
         e.hours::float8 as hours, b.code as booking_code
    from enquiries e left join bookings b on b.id = e.booking_id`;

/** The enquiry store of lib/enquiries-data.ts, on the test database. */
export function sqlEnquiryStore(db: SqlClient): EnquiryStore {
  const one = async (id: string) => {
    const { rows } = await db.query<Record<string, unknown>>(`${ENQUIRY_SELECT} where e.id = $1`, [id]);
    return rows[0] ? mapEnquiryRow(rows[0]) : null;
  };
  return {
    async insert(row) {
      const { rows } = await db.query<{ id: string }>(
        `insert into enquiries (desired_date, preferred_start, hours, act_ids, client_name, email, phone, message, locale)
         values ($1, $2, $3, $4::text[], $5, $6, $7, $8, $9) returning id::text as id`,
        [row.desiredDate, row.preferredStart, row.hours, row.actIds, row.clientName, row.email, row.phone, row.message, row.locale],
      );
      return (await one(rows[0].id))!;
    },
    async list() {
      const { rows } = await db.query<Record<string, unknown>>(`${ENQUIRY_SELECT} order by e.created_at desc`);
      return rows.map(mapEnquiryRow);
    },
    get: one,
    async setStatus(id, status) {
      const { rows } = await db.query("update enquiries set status = $2::enquiry_status where id = $1 returning id", [id, status]);
      return rows.length === 1;
    },
    async linkBooking(id, bookingId) {
      const { rows } = await db.query("update enquiries set booking_id = $2, status = 'answered' where id = $1 returning id", [id, bookingId]);
      return rows.length === 1;
    },
  };
}

/** The hourly job's store of lib/cron-data.ts, on the test database. */
export function sqlCronStore(db: SqlClient): CronStore {
  const admin = sqlAdminBookingStore(db);
  const toBooking = (row: Record<string, unknown>) => mapAdminBookingRow(row, row.act_ids as string[]);
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  return {
    getBookings: admin.getBookings,
    setCalendarEvent: admin.setCalendarEvent,
    markCalendarSyncFailed: admin.markCalendarSyncFailed,
    async startJob(name, leaseSeconds) {
      const { rows } = await db.query<{ r: string | null }>("select start_job($1, $2)::text as r", [name, leaseSeconds]);
      return rows[0].r ?? null;
    },
    async finishJob(name, runId, report) {
      await db.query("select finish_job($1, $2::uuid, $3::jsonb)", [name, runId, JSON.stringify(report)]);
    },
    async expireLapsed(limit) {
      const { rows } = await db.query<{ r: unknown }>("select expire_lapsed_bookings($1) as r", [limit]);
      return ids(rows[0].r);
    },
    async needingCalendarSync(now, limit) {
      const { rows } = await db.query<{ r: unknown }>("select bookings_needing_calendar_sync($1, $2) as r", [now.toUTC().toISO(), limit]);
      return ids(rows[0].r);
    },
    async getAdminBookings(bookingIds) {
      if (bookingIds.length === 0) return [];
      const { rows } = await db.query<Record<string, unknown>>(`${ADMIN_SELECT} where b.id = any($1::uuid[])`, [bookingIds]);
      return rows.map(toBooking);
    },
    async compareCandidates(now) {
      const { rows } = await db.query<Record<string, unknown>>(
        `${ADMIN_SELECT} where (b.status in ('pending', 'accepted') and b.ends_at > $1) or b.calendar_mismatch is not null`,
        [now.toUTC().toISO()],
      );
      return rows.map(toBooking);
    },
    async setCalendarMismatch(id, mismatch) {
      const json = calendarMismatchJson(mismatch);
      await db.query("update bookings set calendar_mismatch = $2::jsonb where id = $1", [id, json ? JSON.stringify(json) : null]);
    },
    async reviewRequestCandidates(endedBefore, endedAfter, limit) {
      const { rows } = await db.query<{ id: string }>(
        `select id::text as id from bookings
          where status = 'accepted' and review_requested_at is null and email is not null
            and ends_at <= $1 and ends_at > $2
          order by ends_at limit $3`,
        [endedBefore.toUTC().toISO(), endedAfter.toUTC().toISO(), limit],
      );
      return rows.map((r) => r.id);
    },
    async claimReviewRequest(id, tokenHash, now) {
      const { rows } = await db.query(
        `update bookings set review_token_hash = $2, review_requested_at = $3
          where id = $1 and status = 'accepted' and review_requested_at is null returning id`,
        [id, tokenHash, now.toUTC().toISO()],
      );
      return rows.length === 1;
    },
    async releaseReviewRequest(id, tokenHash) {
      await db.query("update bookings set review_token_hash = null, review_requested_at = null where id = $1 and review_token_hash = $2", [id, tokenHash]);
    },
    async deleteFinishedBefore(cutoff) {
      const { rows } = await db.query<{ code: string }>(
        "delete from bookings where status in ('declined', 'expired', 'cancelled') and ends_at < $1 returning code",
        [cutoff.toUTC().toISO()],
      );
      return rows.map((r) => r.code);
    },
    async deleteClosedEnquiriesBefore(cutoff) {
      const { rows } = await db.query("delete from enquiries where status = 'closed' and created_at < $1 returning id", [cutoff.toUTC().toISO()]);
      return rows.length;
    },
    async pruneRateLimits(before) {
      const { rows } = await db.query<{ n: number }>("select prune_rate_limits($1) as n", [before.toUTC().toISO()]);
      return Number(rows[0].n);
    },
  };
}

const REVIEW_SELECT = `select r.*, b.code, b.client_name, b.event_type, b.starts_at, b.ends_at,
         coalesce((select array_agg(act_id order by act_id) from booking_acts where booking_id = b.id), '{}') as act_ids
    from reviews r join bookings b on b.id = r.booking_id`;

/** The review stores of lib/reviews-data.ts, on the test database. */
export function sqlReviewStore(db: SqlClient): ReviewStore {
  const toReview = (row: Record<string, unknown>) => mapAdminReviewRow(row, row.act_ids as string[]);
  return {
    async findByTokenHash(hash) {
      const { rows } = await db.query<Record<string, unknown>>(
        `select b.*, exists (select 1 from reviews where booking_id = b.id) as has_review,
                coalesce((select array_agg(act_id order by act_id) from booking_acts where booking_id = b.id), '{}') as act_ids
           from bookings b where b.review_token_hash = $1`,
        [hash],
      );
      return rows[0] ? mapReviewLinkRow(rows[0], rows[0].act_ids as string[], rows[0].has_review === true) : null;
    },
    async submit(hash, input, now) {
      const { rows } = await db.query<{ r: unknown }>("select submit_review($1, $2, $3, $4, $5) as r", [
        hash,
        input.rating,
        input.body,
        input.displayName,
        now.toUTC().toISO(),
      ]);
      return parseSubmitReviewResult(rows[0].r);
    },
    async listForAdmin() {
      const { rows } = await db.query<Record<string, unknown>>(`${REVIEW_SELECT} order by r.created_at desc`);
      return rows.map(toReview);
    },
    async getForAdmin(id) {
      const { rows } = await db.query<Record<string, unknown>>(`${REVIEW_SELECT} where r.id = $1`, [id]);
      return rows[0] ? toReview(rows[0]) : null;
    },
    async setStatus(id, status, now) {
      const { rows } = await db.query("update reviews set status = $2::review_status, decided_at = $3 where id = $1 returning id", [id, status, now.toUTC().toISO()]);
      return rows.length === 1;
    },
    async setReply(id, reply) {
      const { rows } = await db.query("update reviews set artist_reply = $2 where id = $1 returning id", [id, reply]);
      return rows.length === 1;
    },
  };
}

export function sqlPublicReviewStore(db: SqlClient): PublicReviewStore {
  return {
    async published(limit) {
      const { rows } = await db.query<Record<string, unknown>>(
        `select * from published_reviews order by created_at desc${limit ? ` limit ${Number(limit)}` : ""}`,
      );
      return rows.map(mapPublicReviewRow);
    },
    async stats() {
      const { rows } = await db.query<Record<string, unknown>>("select * from review_stats");
      return mapReviewStatsRow(rows[0]);
    },
  };
}

export function sqlCalendarStatusStore(db: SqlClient): CalendarStatusStore {
  return {
    async recordFailure(kind, calendarId, now) {
      const { rows } = await db.query<{ send: boolean }>("select record_calendar_failure($1, $2, $3) as send", [kind, calendarId, now.toUTC().toISO()]);
      return rows[0].send === true;
    },
    async recordOk(now) {
      await db.query("select record_calendar_ok($1)", [now.toUTC().toISO()]);
    },
    async get() {
      const { rows } = await db.query<Record<string, unknown>>("select * from calendar_status");
      return mapCalendarStatusRow(rows[0]);
    },
  };
}

export function sqlSettingsStore(db: SqlClient, data: AvailabilityData): SettingsStore {
  return {
    load: () => data.loadConfig(),
    async save(input) {
      const a = updateSettingsArgs(input);
      await db.query("select update_admin_settings($1::jsonb, $2::jsonb, $3::jsonb)", [
        JSON.stringify(a.p_settings),
        JSON.stringify(a.p_hours),
        JSON.stringify(a.p_acts),
      ]);
    },
  };
}

/** Google Calendar stand-in: hand-made busy events, plus the events the app writes. */
export class FakeCalendar implements CalendarReader, CalendarWriter, GigsEventLister {
  blocking: Interval[] = [];
  handMade: Interval[] = [];
  events = new Map<string, { calendarId: string; input: BookingEventInput }>();
  deleted: string[] = [];
  failWrites: CalendarError | null = null;
  /** Makes every read fail, e.g. a revoked share (edge case 11). */
  failReads: CalendarError | null = null;
  updated: string[] = [];
  /** Events the artist deleted in Google: still listed as "cancelled", as Google does for a while. */
  deletedInGoogle = new Set<string>();
  /** Makes listing the Gigs calendar's events fail (hourly job, task 3). */
  failList: CalendarError | null = null;
  /** Every create, update and delete call, to check that a run did nothing. */
  writeCalls = 0;
  reads = 0;
  private next = 1;

  async blockingBusy(_ids: string[], range: Interval) {
    this.reads++;
    if (this.failReads) throw this.failReads;
    return this.blocking.filter((b) => b.start < range.end && range.start < b.end);
  }
  async gigsHandMadeBusy(_id: string, range: Interval) {
    if (this.failReads) throw this.failReads;
    // App-created events (bookingId property) never block; only hand-made ones do.
    return this.handMade.filter((b) => b.start < range.end && range.start < b.end);
  }
  async listAppEvents(_calendarId: string, range: Interval): Promise<AppEvent[]> {
    if (this.failList) throw this.failList;
    const out: AppEvent[] = [];
    for (const [id, { input }] of this.events) {
      if (!(input.start < range.end && range.start < input.end)) continue;
      out.push({
        id,
        bookingId: input.bookingId,
        status: this.deletedInGoogle.has(id) ? "cancelled" : input.confirmed ? "confirmed" : "tentative",
        start: input.start,
        end: input.end,
      });
    }
    return out;
  }
  /** The artist moves an event in Google. */
  moveInGoogle(eventId: string, start: DateTime, end: DateTime) {
    const e = this.events.get(eventId)!;
    this.events.set(eventId, { ...e, input: { ...e.input, start, end } });
  }
  /** The artist deletes an event in Google: updates now fail with "not found"; listing shows it cancelled. */
  deleteInGoogle(eventId: string) {
    this.deletedInGoogle.add(eventId);
  }
  /** An app event Google has that the database does not point to (a second copy, a leftover). */
  addStrayEvent(bookingId: string, start: DateTime, end: DateTime, confirmed = false): string {
    const id = `evt${this.next++}`;
    this.events.set(id, { calendarId: GIGS_CALENDAR, input: { bookingId, confirmed, title: "stray", start, end, zone: "Europe/Skopje", location: "", description: "" } });
    return id;
  }
  async createBookingEvent(calendarId: string, input: BookingEventInput) {
    this.writeCalls++;
    if (this.failWrites) throw this.failWrites;
    const id = `evt${this.next++}`;
    this.events.set(id, { calendarId, input });
    return id;
  }
  async updateBookingEvent(calendarId: string, eventId: string, input: BookingEventInput) {
    this.writeCalls++;
    if (this.failWrites) throw this.failWrites;
    if (!this.events.has(eventId) || this.deletedInGoogle.has(eventId)) throw new CalendarError("Event not found", "not_found", calendarId);
    this.events.set(eventId, { calendarId, input });
    this.updated.push(eventId);
  }
  async deleteEvent(calendarId: string, eventId: string) {
    this.writeCalls++;
    if (this.failWrites) throw this.failWrites;
    this.events.delete(eventId);
    this.deletedInGoogle.delete(eventId);
    this.deleted.push(eventId);
  }
  /** The bookingId property as Google would store it. */
  bookingIdOf(eventId: string) {
    const e = this.events.get(eventId);
    return e ? { [BOOKING_ID_PROPERTY]: e.input.bookingId } : null;
  }
}

export async function bookingEnv(t: TestDb, options: { now?: () => DateTime; adminEmails?: string[] } = {}) {
  /** The ADMIN_EMAIL addresses: every one receives the artist's notifications. */
  const adminEmails = options.adminEmails ?? [ADMIN_EMAIL];
  await migrate(t.db, MIGRATIONS, { schema: t.schema });
  await t.db.query("update settings set gigs_calendar_id = $1, blocking_calendar_ids = $2::text[]", [GIGS_CALENDAR, [BLOCKING_CALENDAR]]);

  const data = sqlAvailabilityData(t.db);
  const store = sqlBookingStore(t.db);
  const calendar = new FakeCalendar();
  const mailbox: EmailMessage[] = [];
  const logs: string[] = [];
  let failEmails = false;
  /** Addresses the fake provider refuses, like Resend before the domain is verified. */
  const refused = new Set<string>();
  const sendEmail = async (message: EmailMessage) => {
    if (failEmails || refused.has(message.to)) throw new Error("mail down");
    mailbox.push(message);
  };
  const calendarStatus = sqlCalendarStatusStore(t.db);
  const health = createCalendarHealth({
    store: calendarStatus,
    sendEmail,
    adminEmails,
    appUrl: APP_URL,
    serviceAccountEmail: SERVICE_ACCOUNT,
    now: options.now,
    log: (line) => logs.push(line),
  });
  const availability = createAvailabilityService({ data, calendar, now: options.now, health });
  const service = createBookingService({
    availability,
    loadConfig: () => data.loadConfig(),
    store,
    calendar,
    sendEmail,
    appUrl: APP_URL,
    adminEmails,
    now: options.now,
    log: (line) => logs.push(line),
  });
  const enquiryStore = sqlEnquiryStore(t.db);
  const enquiries = createEnquiryService({
    store: enquiryStore,
    loadConfig: () => data.loadConfig(),
    sendEmail,
    adminEmails,
    appUrl: APP_URL,
    now: options.now,
    log: (line) => logs.push(line),
  });

  const adminStore = sqlAdminBookingStore(t.db);
  const admin = createAdminBookingService({
    store: adminStore,
    availability,
    loadConfig: () => data.loadConfig(),
    calendar,
    sendEmail,
    appUrl: APP_URL,
    enquiries: enquiryStore,
    now: options.now,
    log: (line) => logs.push(line),
  });

  const blockStore = sqlBlockStore(t.db);
  let cacheClears = 0;
  const blocks = createBlockService({
    store: blockStore,
    loadZone: async () => (await data.loadConfig()).settings.timezone,
    afterChange: () => {
      cacheClears++;
      availability.clearCache();
    },
    now: options.now,
  });

  const cronStore = sqlCronStore(t.db);
  const job = createHourlyJob({
    store: cronStore,
    calendar,
    events: calendar,
    loadConfig: () => data.loadConfig(),
    sendEmail,
    appUrl: APP_URL,
    health,
    now: options.now,
    log: (line) => logs.push(line),
  });

  const reviewStore = sqlReviewStore(t.db);
  const reviews = createReviewService({
    store: reviewStore,
    loadConfig: () => data.loadConfig(),
    sendEmail,
    adminEmails,
    appUrl: APP_URL,
    now: options.now,
    log: (line) => logs.push(line),
  });

  const clientStore = sqlClientChangeStore(t.db);
  const clientChanges = createClientChangeService({
    store: clientStore,
    availability,
    loadConfig: () => data.loadConfig(),
    calendar,
    sendEmail,
    appUrl: APP_URL,
    adminEmails,
    now: options.now,
    log: (line) => logs.push(line),
  });

  return {
    db: t.db,
    data,
    job,
    clientChanges,
    clientStore,
    reviews,
    reviewStore,
    publicReviews: sqlPublicReviewStore(t.db),
    cronStore,
    store,
    calendar,
    mailbox,
    logs,
    availability,
    service,
    admin,
    adminStore,
    calendarStatus,
    health,
    settingsStore: sqlSettingsStore(t.db, data),
    blocks,
    blockStore,
    enquiries,
    enquiryStore,
    /** How many times a block change cleared the availability cache. */
    cacheClears: () => cacheClears,
    failEmails(on: boolean) {
      failEmails = on;
    },
    /** The fake provider refuses this address from now on. */
    refuseEmailsTo(address: string) {
      refused.add(address);
    },
    async booking(code: string) {
      const { rows } = await t.db.query<Record<string, unknown>>(
        `select b.*, block_range::text as block_range_text,
                (select array_agg(act_id order by act_id) from booking_acts where booking_id = b.id) as act_ids
           from bookings b where code = $1`,
        [code],
      );
      return rows[0] ?? null;
    },
    async count(where = "true") {
      const { rows } = await t.db.query<{ n: number | string }>(`select count(*)::int as n from bookings where ${where}`);
      return Number(rows[0].n);
    },
  };
}

export const ts = toUtc;
