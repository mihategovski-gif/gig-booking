import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checksumOf, migrate, migrationStatus, MigrationError } from "../../scripts/db/migrator";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const REAL_INIT = path.join(process.cwd(), "supabase", "migrations", "0001_init.sql");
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
    expect((await t.db.query<{ id: string }>("select id from acts order by id")).rows.map((r) => r.id)).toEqual(["dj", "piano"]);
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
