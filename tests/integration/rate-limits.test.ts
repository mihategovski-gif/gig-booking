// Rate limits counted in the database (migration 0013, milestone 14), so every
// server instance shares one count: rate_limit_hit(), prune_rate_limits(), and
// the limiter the routes use on top of them.
import path from "node:path";
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDbRateLimiter, rateLimitKeyHash, type RateLimitStore } from "@/lib/rate-limit";
import { migrate } from "../../scripts/db/migrator";
import { bookingEnv } from "../helpers/booking-env";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();
const MIGRATIONS = path.join(process.cwd(), "supabase", "migrations");
const SECRET = "test-secret-for-key-hashes";
const HASH = "a".repeat(64);

describe.skipIf(!available)("rate limits in the database (integration)", () => {
  let t: TestDb;

  beforeEach(async () => {
    t = await openTestDb();
    await migrate(t.db, MIGRATIONS, { schema: t.schema });
  });
  afterEach(async () => {
    await t.close();
  });

  async function hit(bucket: string, keyHash: string, limit: number, windowSeconds: number, at: DateTime): Promise<boolean> {
    const { rows } = await t.db.query<{ ok: boolean }>("select rate_limit_hit($1, $2, $3, $4, $5) as ok", [
      bucket,
      keyHash,
      limit,
      windowSeconds,
      at.toISO(),
    ]);
    return rows[0].ok;
  }

  /** The store the limiter uses, backed by this test database. */
  const store = (): RateLimitStore => ({
    hit: (args) => hit(args.bucket, args.keyHash, args.limit, args.windowSeconds, DateTime.utc()),
  });

  it("allows `limit` requests per window, then refuses; the next window starts again", async () => {
    const start = DateTime.fromISO("2027-01-01T10:00:00Z");
    for (let i = 0; i < 5; i++) expect(await hit("booking", HASH, 5, 3600, start.plus({ minutes: i }))).toBe(true);
    expect(await hit("booking", HASH, 5, 3600, start.plus({ minutes: 30 }))).toBe(false);
    expect(await hit("booking", HASH, 5, 3600, start.plus({ minutes: 59 }))).toBe(false);
    // 11:00 is a new hour window.
    expect(await hit("booking", HASH, 5, 3600, start.plus({ hours: 1 }))).toBe(true);
  });

  it("counts each limit and each client separately", async () => {
    const at = DateTime.fromISO("2027-01-01T10:00:00Z");
    expect(await hit("booking", HASH, 1, 3600, at)).toBe(true);
    expect(await hit("booking", HASH, 1, 3600, at)).toBe(false);
    expect(await hit("enquiry", HASH, 1, 3600, at)).toBe(true);
    expect(await hit("booking", "b".repeat(64), 1, 3600, at)).toBe(true);
  });

  it("counts requests that arrive at the same moment from several instances", async () => {
    const at = DateTime.fromISO("2027-01-01T10:00:00Z");
    const results = await Promise.all(Array.from({ length: 8 }, () => hit("booking", HASH, 5, 3600, at)));
    expect(results.filter(Boolean)).toHaveLength(5);
    const { rows } = await t.db.query<{ hits: number }>("select hits from rate_limit_hits");
    expect(rows).toEqual([{ hits: 8 }]);
  });

  it("refuses a bucket name or key that is not the expected shape, and a limit below 1", async () => {
    const at = DateTime.utc();
    await expect(hit("Booking!", HASH, 5, 3600, at)).rejects.toThrow();
    await expect(hit("booking", "203.0.113.7", 5, 3600, at)).rejects.toThrow(); // never a raw IP
    await expect(hit("booking", HASH, 0, 3600, at)).rejects.toThrow();
  });

  it("prune_rate_limits deletes the windows that started before a time, and only those", async () => {
    await hit("booking", HASH, 5, 3600, DateTime.fromISO("2027-01-01T08:00:00Z"));
    await hit("booking", HASH, 5, 3600, DateTime.fromISO("2027-01-01T09:00:00Z"));
    await hit("booking", HASH, 5, 3600, DateTime.fromISO("2027-01-01T10:00:00Z"));
    const { rows } = await t.db.query<{ n: number }>("select prune_rate_limits($1) as n", ["2027-01-01T09:30:00Z"]);
    expect(Number(rows[0].n)).toBe(2);
    expect((await t.db.query("select * from rate_limit_hits")).rows).toHaveLength(1);
  });

  it("the limiter stores a keyed hash of the IP, never the IP itself", async () => {
    const limiter = createDbRateLimiter("booking", { limit: 2, windowMs: 3_600_000 }, { store: store(), secret: () => SECRET, log: () => {} });
    expect(await limiter.hit("203.0.113.7")).toBe(true);
    expect(await limiter.hit("203.0.113.7")).toBe(true);
    expect(await limiter.hit("203.0.113.7")).toBe(false);
    expect(await limiter.hit("198.51.100.1")).toBe(true);
    const { rows } = await t.db.query<{ key_hash: string }>("select key_hash from rate_limit_hits order by hits desc");
    expect(rows.map((r) => r.key_hash)).toEqual([rateLimitKeyHash(SECRET, "203.0.113.7"), rateLimitKeyHash(SECRET, "198.51.100.1")]);
    const all = JSON.stringify((await t.db.query("select * from rate_limit_hits")).rows);
    expect(all).not.toContain("203.0.113.7");
    // The same IP under another secret gives another hash: a stolen table cannot be matched to IPs without the key.
    expect(rateLimitKeyHash("other-secret", "203.0.113.7")).not.toBe(rateLimitKeyHash(SECRET, "203.0.113.7"));
  });

  it("when the database cannot be reached, the request is allowed and the failure is logged without the IP", async () => {
    const logs: string[] = [];
    const broken: RateLimitStore = {
      hit: async () => {
        throw new Error("connect ECONNREFUSED 203.0.113.7");
      },
    };
    const limiter = createDbRateLimiter("booking", { limit: 1, windowMs: 3_600_000 }, { store: broken, secret: () => SECRET, log: (l) => logs.push(l) });
    expect(await limiter.hit("203.0.113.7")).toBe(true);
    expect(await limiter.hit("203.0.113.7")).toBe(true);
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatch(/^rate limit \(booking\): /);
    for (const l of logs) expect(l).not.toContain("203.0.113.7");
  });

  it("the hourly job deletes windows that started more than a day ago, and keeps newer ones; a second run deletes nothing", async () => {
    const env = await bookingEnv(t);
    const now = DateTime.utc();
    await hit("booking", HASH, 5, 3600, now.minus({ hours: 30 }));
    await hit("enquiry", HASH, 5, 3600, now.minus({ hours: 25 }));
    await hit("booking", HASH, 5, 3600, now.minus({ hours: 2 }));
    await hit("booking", HASH, 5, 3600, now);
    const first = await env.job.run();
    if (first.status !== "done") throw new Error("job did not run");
    expect(first.report.rateLimits).toEqual({ ok: true, deleted: 2 });
    expect((await t.db.query("select * from rate_limit_hits")).rows).toHaveLength(2);
    const second = await env.job.run();
    if (second.status !== "done") throw new Error("job did not run");
    expect(second.report.rateLimits).toEqual({ ok: true, deleted: 0 });
  });
});
