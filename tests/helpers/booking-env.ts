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
import { BOOKING_ID_PROPERTY, CalendarError, type BookingEventInput, type CalendarReader, type CalendarWriter } from "@/lib/calendar";
import {
  createBookingRequestArgs,
  mapActRow,
  mapAdminBookingRow,
  mapCalendarStatusRow,
  parseChangeTimeResult,
  mapBookableHoursRow,
  mapBookingDetailsRow,
  mapSettingsRow,
  parseInsertResult,
  parseTstzRange,
} from "@/lib/db-mappers";
import type { EmailMessage } from "@/lib/email";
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
      const { rows } = await db.query<{ status: StoredBooking["status"]; expires_at: unknown; block_range: string }>(
        `select status, expires_at, block_range::text as block_range from bookings
          where status in ('pending', 'accepted') and block_range && $1::tstzrange`,
        [range(r)],
      );
      return rows.map((row) => ({ status: row.status, expiresAt: toUtc(row.expires_at), blockRange: parseTstzRange(row.block_range) }));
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
      await db.query("update bookings set google_event_id = $2, calendar_sync_failed = false where id = $1", [id, eventId]);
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

const ADMIN_SELECT = `select b.*, b.block_range::text as block_range,
         coalesce((select array_agg(act_id order by act_id) from booking_acts where booking_id = b.id), '{}') as act_ids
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
                decided_at = case when $4 then $5::timestamptz else decided_at end
          where id = $1 and status::text = any($6::text[])
            and (not $7 or (expires_at > $5::timestamptz and starts_at > $5::timestamptz))
          returning id`,
        [id, input.to, input.message, input.setDecidedAt, at, input.from, input.requireLiveHold],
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
export class FakeCalendar implements CalendarReader, CalendarWriter {
  blocking: Interval[] = [];
  handMade: Interval[] = [];
  events = new Map<string, { calendarId: string; input: BookingEventInput }>();
  deleted: string[] = [];
  failWrites: CalendarError | null = null;
  /** Makes every read fail, e.g. a revoked share (edge case 11). */
  failReads: CalendarError | null = null;
  updated: string[] = [];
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
  async createBookingEvent(calendarId: string, input: BookingEventInput) {
    if (this.failWrites) throw this.failWrites;
    const id = `evt${this.next++}`;
    this.events.set(id, { calendarId, input });
    return id;
  }
  async updateBookingEvent(calendarId: string, eventId: string, input: BookingEventInput) {
    if (this.failWrites) throw this.failWrites;
    if (!this.events.has(eventId)) throw new CalendarError("Event not found", "not_found", calendarId);
    this.events.set(eventId, { calendarId, input });
    this.updated.push(eventId);
  }
  async deleteEvent(calendarId: string, eventId: string) {
    if (this.failWrites) throw this.failWrites;
    this.events.delete(eventId);
    this.deleted.push(eventId);
  }
  /** The bookingId property as Google would store it. */
  bookingIdOf(eventId: string) {
    const e = this.events.get(eventId);
    return e ? { [BOOKING_ID_PROPERTY]: e.input.bookingId } : null;
  }
}

export async function bookingEnv(t: TestDb, options: { now?: () => DateTime } = {}) {
  await migrate(t.db, MIGRATIONS, { schema: t.schema });
  await t.db.query("update settings set gigs_calendar_id = $1, blocking_calendar_ids = $2::text[]", [GIGS_CALENDAR, [BLOCKING_CALENDAR]]);

  const data = sqlAvailabilityData(t.db);
  const store = sqlBookingStore(t.db);
  const calendar = new FakeCalendar();
  const mailbox: EmailMessage[] = [];
  const logs: string[] = [];
  let failEmails = false;
  const sendEmail = async (message: EmailMessage) => {
    if (failEmails) throw new Error("mail down");
    mailbox.push(message);
  };
  const calendarStatus = sqlCalendarStatusStore(t.db);
  const health = createCalendarHealth({
    store: calendarStatus,
    sendEmail,
    adminEmail: ADMIN_EMAIL,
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
    adminEmail: ADMIN_EMAIL,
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
    now: options.now,
    log: (line) => logs.push(line),
  });

  return {
    db: t.db,
    data,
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
    failEmails(on: boolean) {
      failEmails = on;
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
