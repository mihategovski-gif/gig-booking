// Blocked dates (plan section 20): time the artist blocks off in admin
// without opening Google Calendar.
//
// - Whole days run from local midnight of the first day to local midnight
//   after the last day, in the artist's timezone (edge case 16). Otherwise the
//   block runs from the start time on the first day to the end time on the
//   last day.
// - Every block counts as busy in availability (section 6.2, read from the
//   database on every request); the calendar cache is cleared after each
//   change anyway, as the plan asks.
// - A block may overlap pending or accepted bookings. They are listed as a
//   warning and never changed (edge case 15).
// - Blocks are NEVER written to Google Calendar: this module has no calendar
//   dependency at all.
//
// Every dependency is injected so tests can use the test database.

import { DateTime } from "luxon";
import type { BookingStatus, Interval } from "./availability";
import { parseIsoDate, parseTimeOfDay, wallClockToUtc } from "./time";
import type { ActId } from "./types";

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** What the admin form sends: dates and times are local, in the artist's timezone. */
export interface BlockInput {
  /** YYYY-MM-DD */
  fromDate: string;
  /** YYYY-MM-DD, on or after fromDate */
  toDate: string;
  wholeDays: boolean;
  /** HH:MM; only when wholeDays is false */
  startTime?: string | null;
  /** HH:MM; only when wholeDays is false */
  endTime?: string | null;
  note?: string | null;
}

export type BlockRangeResult = { ok: true; range: Interval } | { ok: false; fieldErrors: Record<string, string[]> };

/**
 * The block as UTC instants. Whole days: local midnight of `fromDate` to local
 * midnight after `toDate` (23 or 25 hours on a clock-change day). With times:
 * `startTime` on `fromDate` to `endTime` on `toDate`; a local time skipped by a
 * clock change is refused, a repeated one uses its first occurrence.
 */
export function blockRange(input: BlockInput, zone: string): BlockRangeResult {
  const from = parseIsoDate(input.fromDate);
  const to = parseIsoDate(input.toDate);
  const errors: Record<string, string[]> = {};
  if (!from) errors.fromDate = ["Must be a date (YYYY-MM-DD)"];
  if (!to) errors.toDate = ["Must be a date (YYYY-MM-DD)"];
  if (from && to && input.toDate < input.fromDate) errors.toDate = ["Must be on or after the first day"];
  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };

  if (input.wholeDays) {
    const start = DateTime.fromObject(from!, { zone }).startOf("day");
    const end = DateTime.fromObject(to!, { zone }).plus({ days: 1 }).startOf("day");
    return { ok: true, range: { start: start.toUTC(), end: end.toUTC() } };
  }

  const time = (value: string | null | undefined, field: "startTime" | "endTime") => {
    if (!value || !/^\d{2}:\d{2}$/.test(value)) {
      errors[field] = ["Must be a time (HH:MM)"];
      return null;
    }
    try {
      return parseTimeOfDay(value);
    } catch {
      errors[field] = ["Must be a time (HH:MM)"];
      return null;
    }
  };
  const startMin = time(input.startTime, "startTime");
  const endMin = time(input.endTime, "endTime");
  if (startMin === null || endMin === null) return { ok: false, fieldErrors: errors };

  const start = wallClockToUtc({ ...from!, hour: Math.floor(startMin / 60), minute: startMin % 60 }, zone);
  const end = wallClockToUtc({ ...to!, hour: Math.floor(endMin / 60), minute: endMin % 60 }, zone);
  if (!start) errors.startTime = ["This time does not exist on that date (the clocks change)"];
  if (!end) errors.endTime = ["This time does not exist on that date (the clocks change)"];
  if (start && end && end <= start) errors.endTime = ["Must be after the start"];
  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  return { ok: true, range: { start: start!, end: end! } };
}

/** A stored block. */
export interface Block {
  id: string;
  start: DateTime;
  end: DateTime;
  note: string | null;
  createdAt: DateTime;
}

/** A block as the admin form shows it again: whole days when both ends fall on local midnight. */
export interface BlockForm {
  fromDate: string;
  toDate: string;
  wholeDays: boolean;
  startTime: string | null;
  endTime: string | null;
}

export function blockToForm(b: Pick<Block, "start" | "end">, zone: string): BlockForm {
  const s = b.start.setZone(zone);
  const e = b.end.setZone(zone);
  const midnight = (d: DateTime) => d.hour === 0 && d.minute === 0 && d.second === 0 && d.millisecond === 0;
  if (midnight(s) && midnight(e)) {
    return { fromDate: s.toISODate()!, toDate: e.minus({ days: 1 }).toISODate()!, wholeDays: true, startTime: null, endTime: null };
  }
  return { fromDate: s.toISODate()!, toDate: e.toISODate()!, wholeDays: false, startTime: s.toFormat("HH:mm"), endTime: e.toFormat("HH:mm") };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/** A pending or accepted booking inside a block, for the warning (edge case 15). */
export interface OverlappingBooking {
  id: string;
  code: string;
  status: BookingStatus;
  source: "web" | "manual";
  start: DateTime;
  end: DateTime;
  clientName: string;
  eventType: string;
  actIds: ActId[];
}

export interface BlockStore {
  /** Blocks that have not ended by `now`, soonest first. */
  listCurrent(now: DateTime): Promise<Block[]>;
  get(id: string): Promise<Block | null>;
  insert(range: Interval, note: string | null): Promise<Block>;
  /** null when the block does not exist. */
  update(id: string, range: Interval, note: string | null): Promise<Block | null>;
  /** false when the block does not exist. */
  delete(id: string): Promise<boolean>;
  /**
   * Accepted bookings, and pending ones whose hold is live at `now`, whose
   * block_range (gig plus setup and pack-down) overlaps `range`. Soonest first.
   */
  activeBookingsOverlapping(range: Interval, now: DateTime): Promise<OverlappingBooking[]>;
}

export interface BlockServiceDeps {
  store: BlockStore;
  /** Artist's timezone, from settings. */
  loadZone(): Promise<string>;
  /** Called after every add, change or delete: clears the availability cache. */
  afterChange?: () => void;
  now?: () => DateTime;
}

/** A block with its form view and the bookings inside it. */
export interface BlockDetails {
  block: Block;
  form: BlockForm;
  overlapping: OverlappingBooking[];
}

export type BlockSaveResult =
  | ({ ok: true } & BlockDetails)
  | { ok: false; status: 400; error: "invalid_request"; fieldErrors: Record<string, string[]> }
  | { ok: false; status: 404; error: "not_found" };

const cleanNote = (note: string | null | undefined) => note?.trim() || null;

export function createBlockService(deps: BlockServiceDeps) {
  const now = deps.now ?? (() => DateTime.utc());

  async function prepare(input: BlockInput): Promise<{ ok: true; range: Interval; zone: string } | Extract<BlockSaveResult, { status: 400 }>> {
    const zone = await deps.loadZone();
    const result = blockRange(input, zone);
    if (!result.ok) return { ok: false, status: 400, error: "invalid_request", fieldErrors: result.fieldErrors };
    if (result.range.end <= now()) {
      return { ok: false, status: 400, error: "invalid_request", fieldErrors: { toDate: ["The block has already ended"] } };
    }
    return { ok: true, range: result.range, zone };
  }

  async function details(block: Block, zone: string, at: DateTime): Promise<BlockDetails> {
    return { block, form: blockToForm(block, zone), overlapping: await deps.store.activeBookingsOverlapping(block, at) };
  }

  return {
    /** Current and upcoming blocks, soonest first, each with the bookings inside it. */
    async list(): Promise<BlockDetails[]> {
      const at = now();
      const [zone, blocks] = await Promise.all([deps.loadZone(), deps.store.listCurrent(at)]);
      return Promise.all(blocks.map((block) => details(block, zone, at)));
    },

    async create(input: BlockInput): Promise<BlockSaveResult> {
      const prepared = await prepare(input);
      if (!prepared.ok) return prepared;
      const block = await deps.store.insert(prepared.range, cleanNote(input.note));
      deps.afterChange?.();
      return { ok: true, ...(await details(block, prepared.zone, now())) };
    },

    async update(id: string, input: BlockInput): Promise<BlockSaveResult> {
      const prepared = await prepare(input);
      if (!prepared.ok) return prepared;
      const block = await deps.store.update(id, prepared.range, cleanNote(input.note));
      if (!block) return { ok: false, status: 404, error: "not_found" };
      deps.afterChange?.();
      return { ok: true, ...(await details(block, prepared.zone, now())) };
    },

    async remove(id: string): Promise<{ ok: true } | { ok: false; status: 404; error: "not_found" }> {
      const done = await deps.store.delete(id);
      if (!done) return { ok: false, status: 404, error: "not_found" };
      deps.afterChange?.();
      return { ok: true };
    },
  };
}

export type BlockService = ReturnType<typeof createBlockService>;
