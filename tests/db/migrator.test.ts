import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checksumOf, migrate, migrationStatus, MigrationError } from "../../scripts/db/migrator";
import { openTestDb, testDbAvailable, testDbKind, type TestDb } from "../helpers/test-db";

const MIGRATIONS = path.join(process.cwd(), "supabase", "migrations");
const REAL_INIT = path.join(MIGRATIONS, "0001_init.sql");
const available = await testDbAvailable();

describe.skipIf(!available)("migration runner", () => {
  let t: TestDb;
  let dir: string;

  const tableExists = async (name: string) =>
    (
      await t.db.query<{ e: boolean }>(
        `select exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = $1 and c.relname = $2) as e`,
        [t.schema, name],
      )
    ).rows[0].e;

  const recorded = async () =>
    (await t.db.query<{ filename: string }>(`select filename from "${t.schema}".schema_migrations order by filename`)).rows.map(
      (r) => r.filename,
    );

  beforeEach(async () => {
    t = await openTestDb();
    dir = await mkdtemp(path.join(tmpdir(), "migrations-"));
  });

  afterEach(async () => {
    await t.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("applies pending files in file-name order and records checksums", async () => {
    // Written out of order on purpose; 0002 depends on 0001.
    await writeFile(path.join(dir, "0002_b.sql"), "insert into t (v) values ('second');");
    await writeFile(path.join(dir, "0001_a.sql"), "create table t (n serial, v text); insert into t (v) values ('first');");
    await writeFile(path.join(dir, "README.txt"), "not a migration");

    const result = await migrate(t.db, dir, { schema: t.schema });

    expect(result.createdTrackingTable).toBe(true);
    expect(result.applied).toEqual(["0001_a.sql", "0002_b.sql"]);
    const rows = (await t.db.query<{ v: string }>("select v from t order by n")).rows.map((r) => r.v);
    expect(rows).toEqual(["first", "second"]);
    const sums = (await t.db.query<{ filename: string; checksum: string }>(
      `select filename, checksum from "${t.schema}".schema_migrations order by filename`,
    )).rows;
    expect(sums[0].checksum).toBe(checksumOf(await readFile(path.join(dir, "0001_a.sql"), "utf8")));
  });

  it("enables row level security on schema_migrations", async () => {
    await migrate(t.db, dir, { schema: t.schema });
    const { rows } = await t.db.query<{ rls: boolean }>(
      `select c.relrowsecurity as rls from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relname = 'schema_migrations'`,
      [t.schema],
    );
    expect(rows[0].rls).toBe(true);
  });

  it("is a no-op when run twice", async () => {
    await writeFile(path.join(dir, "0001_a.sql"), "create table t (v text); insert into t values ('x');");
    await migrate(t.db, dir, { schema: t.schema });
    const second = await migrate(t.db, dir, { schema: t.schema });

    expect(second).toEqual({
      createdTrackingTable: false,
      baselined: [],
      applied: [],
      alreadyApplied: ["0001_a.sql"],
    });
    expect((await t.db.query("select * from t")).rows).toHaveLength(1);
  });

  it("applies the real 0001_init.sql: nine tables and the seed data", async () => {
    await writeFile(path.join(dir, "0001_init.sql"), await readFile(REAL_INIT, "utf8"));
    const result = await migrate(t.db, dir, { schema: t.schema });
    expect(result.applied).toEqual(["0001_init.sql"]);
    for (const table of ["settings", "bookable_hours", "acts", "bookings", "booking_acts", "reviews", "blocked_periods", "enquiries", "gallery_items"]) {
      expect(await tableExists(table), table).toBe(true);
    }
    expect((await t.db.query("select * from bookable_hours")).rows).toHaveLength(7);
    // 0001 (applied before the piano-only scope change) seeds two acts; 0011 removes the other one.
    const seeded = (await t.db.query<{ id: string }>("select id from acts order by id")).rows.map((r) => r.id);
    expect(seeded).toHaveLength(2);
    expect(seeded).toContain("piano");
  });

  /** Copies the real migration files whose names pass `keep` into the test folder. */
  async function copyReal(keep: (file: string) => boolean) {
    const { readdir } = await import("node:fs/promises");
    for (const f of (await readdir(MIGRATIONS)).filter((f) => f.endsWith(".sql") && keep(f)).sort()) {
      await writeFile(path.join(dir, f), await readFile(path.join(MIGRATIONS, f), "utf8"));
    }
  }

  it("all real migrations end with piano as the only act (0011_piano_only.sql)", async () => {
    await copyReal(() => true);
    const result = await migrate(t.db, dir, { schema: t.schema });
    expect(result.applied).toContain("0011_piano_only.sql");
    const { rows } = await t.db.query<{ id: string; is_active: boolean; sort_order: number }>(
      "select id, is_active, sort_order from acts order by id",
    );
    expect(rows).toEqual([{ id: "piano", is_active: true, sort_order: 1 }]);
  });

  it("0012_client_changes.sql marks bookings cancelled before it as cancelled by the artist, with no history rows", async () => {
    await copyReal((f) => f < "0012");
    await migrate(t.db, dir, { schema: t.schema });
    await t.db.query(
      `insert into bookings (code, status, starts_at, ends_at, block_range, expires_at, client_name, email, phone, event_type, venue_name, venue_address)
       values ('MIGRATE012', 'cancelled', '2027-06-12T18:00Z', '2027-06-12T22:00Z', '[2027-06-12T17:30Z,2027-06-12T22:15Z)', '2027-06-01T00:00Z',
               'Ana', 'ana@example.com', '070000000', 'Wedding', 'Hotel', 'Quay 1')`,
    );
    await copyReal((f) => f < "0013");
    const result = await migrate(t.db, dir, { schema: t.schema });
    expect(result.applied).toEqual(["0012_client_changes.sql"]);
    const { rows } = await t.db.query<{ cancelled_by: string; changes: number }>(
      "select cancelled_by, (select count(*)::int from booking_changes) as changes from bookings where code = 'MIGRATE012'",
    );
    expect(rows).toEqual([{ cancelled_by: "artist", changes: 0 }]);
    const settings = await t.db.query<{ client_change_days: number; contact_email: string | null }>("select client_change_days, contact_email from settings");
    expect(settings.rows).toEqual([{ client_change_days: 3, contact_email: null }]);
  });

  it("0011_piano_only.sql refuses to run while a booking includes the removed act, and changes nothing", async () => {
    await copyReal((f) => f < "0011");
    await migrate(t.db, dir, { schema: t.schema });
    const { rows } = await t.db.query<{ id: string }>(
      `insert into bookings (code, starts_at, ends_at, block_range, expires_at, client_name, email, phone, event_type, venue_name, venue_address)
       values ('MIGRATE001', '2027-06-12T18:00Z', '2027-06-12T22:00Z', '[2027-06-12T16:30Z,2027-06-12T23:00Z)', '2027-06-01T00:00Z',
               'Ana', 'ana@example.com', '070000000', 'Wedding', 'Hotel', 'Quay 1')
       returning id`,
    );
    await t.db.query("insert into booking_acts (booking_id, act_id) values ($1, 'dj')", [rows[0].id]);

    await copyReal((f) => f.startsWith("0011"));
    await expect(migrate(t.db, dir, { schema: t.schema })).rejects.toThrow(/Some bookings include the act/);
    expect(await recorded()).not.toContain("0011_piano_only.sql");
    expect((await t.db.query("select * from acts")).rows).toHaveLength(2);
    expect((await t.db.query("select * from booking_acts")).rows).toHaveLength(1);
  });

  it("applies 0002_api_role_grants.sql without the Supabase roles", async () => {
    for (const f of ["0001_init.sql", "0002_api_role_grants.sql"]) {
      await writeFile(path.join(dir, f), await readFile(path.join(MIGRATIONS, f), "utf8"));
    }
    const result = await migrate(t.db, dir, { schema: t.schema });
    expect(result.applied).toEqual(["0001_init.sql", "0002_api_role_grants.sql"]);
  });

  // Creating roles is cluster-wide, so only on the throwaway in-memory database.
  it.skipIf(testDbKind !== "pglite")("0002 lets service_role read and write, and gives anon and authenticated nothing", async () => {
    await t.db.exec("create role service_role; create role anon; create role authenticated;");
    await t.db.exec(await readFile(path.join(MIGRATIONS, "0001_init.sql"), "utf8"));
    await t.db.exec("grant truncate, references, trigger on all tables in schema public to anon, authenticated");
    await t.db.exec(await readFile(path.join(MIGRATIONS, "0002_api_role_grants.sql"), "utf8"));

    const can = async (role: string, table: string, priv: string) =>
      (await t.db.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) as ok", [role, table, priv])).rows[0].ok;
    for (const table of ["settings", "bookings", "blocked_periods", "gallery_items"]) {
      for (const priv of ["select", "insert", "update", "delete"]) expect(await can("service_role", table, priv), `${table} ${priv}`).toBe(true);
      for (const role of ["anon", "authenticated"]) {
        for (const priv of ["select", "insert", "update", "delete", "truncate"]) expect(await can(role, table, priv), `${role} ${table} ${priv}`).toBe(false);
      }
    }
    expect(await can("service_role", "published_reviews", "select")).toBe(true);
    expect(await can("service_role", "settings", "truncate")).toBe(false);
  });

  it("baselines a hand-applied schema without running 0001_init.sql again", async () => {
    const sql = await readFile(REAL_INIT, "utf8");
    await t.db.exec(sql); // applied by hand, no schema_migrations
    await writeFile(path.join(dir, "0001_init.sql"), sql);
    await writeFile(path.join(dir, "0002_next.sql"), "alter table settings add column extra text;");

    const result = await migrate(t.db, dir, { schema: t.schema });

    expect(result.baselined).toEqual(["0001_init.sql"]);
    expect(result.applied).toEqual(["0002_next.sql"]);
    expect(await recorded()).toEqual(["0001_init.sql", "0002_next.sql"]);
    // Seed was not inserted twice (it would have failed on the primary key anyway).
    expect((await t.db.query("select * from settings")).rows).toHaveLength(1);
  });

  it("stops on a changed checksum, naming the file, and applies nothing", async () => {
    await writeFile(path.join(dir, "0001_a.sql"), "create table t (v text);");
    await migrate(t.db, dir, { schema: t.schema });

    await writeFile(path.join(dir, "0001_a.sql"), "create table t (v text, w text);");
    await writeFile(path.join(dir, "0002_b.sql"), "create table u (v text);");

    const run = migrate(t.db, dir, { schema: t.schema });
    await expect(run).rejects.toThrow(MigrationError);
    await expect(migrate(t.db, dir, { schema: t.schema })).rejects.toThrow(/0001_a\.sql/);
    expect(await tableExists("u")).toBe(false);
    expect(await recorded()).toEqual(["0001_a.sql"]);
  });

  it("treats CRLF and LF checkouts of the same file as unchanged", async () => {
    await writeFile(path.join(dir, "0001_a.sql"), "create table t (v text);\ninsert into t values ('x');\n");
    await migrate(t.db, dir, { schema: t.schema });
    await writeFile(path.join(dir, "0001_a.sql"), "create table t (v text);\r\ninsert into t values ('x');\r\n");
    const again = await migrate(t.db, dir, { schema: t.schema });
    expect(again.applied).toEqual([]);
  });

  it("rolls back a failing migration and records nothing for it", async () => {
    await writeFile(path.join(dir, "0001_a.sql"), "create table t (v text);");
    await writeFile(path.join(dir, "0002_bad.sql"), "create table half (v text); select * from no_such_table;");

    await expect(migrate(t.db, dir, { schema: t.schema })).rejects.toThrow(/0002_bad\.sql/);
    expect(await recorded()).toEqual(["0001_a.sql"]);
    expect(await tableExists("half")).toBe(false);
  });

  it("db:status reports applied and pending files without creating anything", async () => {
    await writeFile(path.join(dir, "0001_a.sql"), "create table t (v text);");
    const before = await migrationStatus(t.db, dir, { schema: t.schema });
    expect(before.trackingTableExists).toBe(false);
    expect(before.pending).toEqual(["0001_a.sql"]);
    expect(await tableExists("schema_migrations")).toBe(false);

    await migrate(t.db, dir, { schema: t.schema });
    await writeFile(path.join(dir, "0002_b.sql"), "create table u (v text);");
    const after = await migrationStatus(t.db, dir, { schema: t.schema });
    expect(after.applied.map((a) => a.filename)).toEqual(["0001_a.sql"]);
    expect(after.pending).toEqual(["0002_b.sql"]);
    expect(await tableExists("u")).toBe(false);
  });

  it("releases its advisory lock so a later run can proceed", async () => {
    await migrate(t.db, dir, { schema: t.schema });
    const { rows } = await t.db.query<{ got: boolean }>("select pg_try_advisory_lock(727431001) as got");
    expect(rows[0].got).toBe(true);
  });
});
