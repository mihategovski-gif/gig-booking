// Migration runner. Pure logic over a small SQL interface so it runs against
// node-postgres (the real database) and PGlite (tests) alike.
//
// Rules (IMPLEMENTATION_PLAN.md section 3, Database automation):
// - schema_migrations records each applied file and its SHA-256 checksum.
// - Pending files are applied in file-name order, each in its own transaction.
// - Baseline: an empty schema_migrations next to an existing settings table
//   means 0001_init.sql was applied by hand; it is recorded, not run.
// - A recorded file whose checksum changed stops the run.
// - One advisory lock covers the whole run.
// - Nothing is ever dropped, truncated or deleted.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export interface SqlClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Runs SQL that may contain several statements, without parameters. */
  exec(sql: string): Promise<void>;
}

export interface MigrationFile {
  filename: string;
  checksum: string;
  sql: string;
}

export interface AppliedMigration {
  filename: string;
  checksum: string;
  applied_at: Date | string;
}

export interface MigrateResult {
  createdTrackingTable: boolean;
  baselined: string[];
  applied: string[];
  alreadyApplied: string[];
}

export interface StatusResult {
  trackingTableExists: boolean;
  applied: AppliedMigration[];
  pending: string[];
  changed: string[];
  missing: string[];
  wouldBaseline: boolean;
}

export const BASELINE_FILE = "0001_init.sql";
// Arbitrary constant shared by every run of the migrator.
export const MIGRATION_LOCK_KEY = 727_431_001;

export class MigrationError extends Error {}

/**
 * Checksum of a migration file. Line endings are normalised and a leading BOM
 * removed, so a checkout on Windows (CRLF) and on Linux (LF) agree.
 */
export function checksumOf(contents: string): string {
  const normalised = contents.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  return createHash("sha256").update(normalised, "utf8").digest("hex");
}

export async function readMigrationFiles(dir: string): Promise<MigrationFile[]> {
  const names = (await readdir(dir))
    .filter((name) => name.toLowerCase().endsWith(".sql"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const files: MigrationFile[] = [];
  for (const filename of names) {
    const sql = await readFile(path.join(dir, filename), "utf8");
    files.push({ filename, sql, checksum: checksumOf(sql) });
  }
  return files;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function tableExists(db: SqlClient, schema: string, table: string): Promise<boolean> {
  const { rows } = await db.query<{ exists: boolean }>(
    `select exists (
       select 1 from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')
     ) as exists`,
    [schema, table],
  );
  return rows[0]?.exists === true;
}

async function readApplied(db: SqlClient, schema: string): Promise<AppliedMigration[]> {
  const { rows } = await db.query<AppliedMigration>(
    `select filename, checksum, applied_at
       from ${quoteIdent(schema)}.schema_migrations
      order by filename`,
  );
  return rows;
}

function compare(files: MigrationFile[], applied: AppliedMigration[]) {
  const byName = new Map(files.map((f) => [f.filename, f]));
  const changed: string[] = [];
  const missing: string[] = [];
  for (const row of applied) {
    const file = byName.get(row.filename);
    if (!file) missing.push(row.filename);
    else if (file.checksum !== row.checksum) changed.push(row.filename);
  }
  const appliedNames = new Set(applied.map((r) => r.filename));
  const pending = files.filter((f) => !appliedNames.has(f.filename));
  return { changed, missing, pending };
}

function assertUnchanged(changed: string[], missing: string[]) {
  if (changed.length > 0) {
    throw new MigrationError(
      `Applied migration ${changed.join(", ")} has been edited since it was applied ` +
        `(checksum mismatch). Applied migrations must never change: restore the file ` +
        `and put the change in a new numbered migration.`,
    );
  }
  if (missing.length > 0) {
    throw new MigrationError(
      `Applied migration ${missing.join(", ")} is missing from the migrations folder. ` +
        `Applied migrations must never be deleted: restore the file.`,
    );
  }
}

/** Reads the state of the database without changing anything. */
export async function migrationStatus(
  db: SqlClient,
  dir: string,
  options: { schema?: string } = {},
): Promise<StatusResult> {
  const schema = options.schema ?? "public";
  const files = await readMigrationFiles(dir);
  const trackingTableExists = await tableExists(db, schema, "schema_migrations");
  const applied = trackingTableExists ? await readApplied(db, schema) : [];
  const { changed, missing, pending } = compare(files, applied);
  const wouldBaseline =
    applied.length === 0 &&
    (await tableExists(db, schema, "settings")) &&
    files.some((f) => f.filename === BASELINE_FILE);
  return {
    trackingTableExists,
    applied,
    pending: pending.map((p) => p.filename),
    changed,
    missing,
    wouldBaseline,
  };
}

export async function migrate(
  db: SqlClient,
  dir: string,
  options: { schema?: string; log?: (line: string) => void } = {},
): Promise<MigrateResult> {
  const schema = options.schema ?? "public";
  const log = options.log ?? (() => {});
  const s = quoteIdent(schema);
  const files = await readMigrationFiles(dir);

  await db.query("select pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
  try {
    const result: MigrateResult = {
      createdTrackingTable: false,
      baselined: [],
      applied: [],
      alreadyApplied: [],
    };

    if (!(await tableExists(db, schema, "schema_migrations"))) {
      await db.exec(
        `create table if not exists ${s}.schema_migrations (
           filename   text primary key,
           checksum   text not null,
           applied_at timestamptz not null default now()
         );
         alter table ${s}.schema_migrations enable row level security;`,
      );
      result.createdTrackingTable = true;
      log("Created table schema_migrations (row level security on, no policies).");
    } else {
      // Make sure row level security is on, without touching it if it already is.
      const { rows } = await db.query<{ rls: boolean }>(
        `select c.relrowsecurity as rls
           from pg_catalog.pg_class c
           join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = $1 and c.relname = 'schema_migrations'`,
        [schema],
      );
      if (rows[0] && !rows[0].rls) {
        await db.exec(`alter table ${s}.schema_migrations enable row level security;`);
        log("Enabled row level security on schema_migrations.");
      }
    }

    let applied = await readApplied(db, schema);

    // Baseline a schema that was applied by hand.
    if (applied.length === 0 && (await tableExists(db, schema, "settings"))) {
      const baseline = files.find((f) => f.filename === BASELINE_FILE);
      if (!baseline) {
        throw new MigrationError(
          `The settings table exists but ${BASELINE_FILE} is missing, so the existing schema cannot be baselined.`,
        );
      }
      await db.query(
        `insert into ${s}.schema_migrations (filename, checksum) values ($1, $2)`,
        [baseline.filename, baseline.checksum],
      );
      result.baselined.push(baseline.filename);
      log(`Baseline: the schema already exists, recorded ${baseline.filename} as applied without running it.`);
      applied = await readApplied(db, schema);
    }

    const { changed, missing, pending } = compare(files, applied);
    assertUnchanged(changed, missing);
    result.alreadyApplied = applied
      .map((a) => a.filename)
      .filter((name) => !result.baselined.includes(name));

    for (const file of pending) {
      log(`Applying ${file.filename} ...`);
      await db.exec("begin");
      try {
        await db.exec(file.sql);
        await db.query(
          `insert into ${s}.schema_migrations (filename, checksum) values ($1, $2)`,
          [file.filename, file.checksum],
        );
        await db.exec("commit");
      } catch (error) {
        await db.exec("rollback").catch(() => {});
        const message = error instanceof Error ? error.message : String(error);
        throw new MigrationError(`Migration ${file.filename} failed and was rolled back: ${message}`);
      }
      result.applied.push(file.filename);
      log(`Applied ${file.filename}.`);
    }

    return result;
  } finally {
    await db.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => {});
  }
}
