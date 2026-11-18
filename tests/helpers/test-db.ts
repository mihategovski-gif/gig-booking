// Test database for integration tests. NEVER connects to DATABASE_URL.
//
// - TEST_DATABASE_URL set: each test gets a fresh, uniquely named schema in
//   that database, dropped afterwards. Refuses to run if it equals DATABASE_URL.
// - Otherwise: an in-process PGlite database with btree_gist.
// - If neither works, integration tests are skipped with a message.
import { loadEnvConfig } from "@next/env";
import { randomBytes } from "node:crypto";
import type { SqlClient } from "../../scripts/db/migrator";

loadEnvConfig(process.cwd(), true, { info: () => {}, error: () => {} });

export interface TestDb {
  db: SqlClient;
  /** Schema the migrator should use. */
  schema: string;
  close(): Promise<void>;
}

const testUrl = process.env.TEST_DATABASE_URL?.trim() || "";
const realUrl = process.env.DATABASE_URL?.trim() || "";

if (testUrl && testUrl === realUrl) {
  throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing to run tests against the real database.");
}

export const testDbKind: "url" | "pglite" = testUrl ? "url" : "pglite";

async function pglite(): Promise<TestDb> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { btree_gist } = await import("@electric-sql/pglite/contrib/btree_gist");
  const pg = new PGlite({ extensions: { btree_gist } });
  const db: SqlClient = {
    async query<T>(sql: string, params?: unknown[]) {
      const r = await pg.query<T>(sql, params as unknown[] | undefined);
      return { rows: r.rows };
    },
    async exec(sql: string) {
      await pg.exec(sql);
    },
  };
  return { db, schema: "public", close: () => pg.close() };
}

async function fromUrl(): Promise<TestDb> {
  const { connect, pgAdapter } = await import("../../scripts/db/connect");
  const client = await connect(testUrl);
  const schema = `test_${randomBytes(6).toString("hex")}`;
  await client.query(`create schema "${schema}"`);
  await client.query(`set search_path to "${schema}", public`);
  return {
    db: pgAdapter(client),
    schema,
    async close() {
      // Only ever drops the throwaway schema this helper created, in the test database.
      await client.query(`drop schema if exists "${schema}" cascade`);
      await client.end();
    },
  };
}

/**
 * A second, independent connection to the same throwaway schema, for real
 * concurrency tests. Only with TEST_DATABASE_URL: PGlite has one connection.
 */
export async function openSecondConnection(t: TestDb): Promise<{ db: SqlClient; close(): Promise<void> }> {
  if (testDbKind !== "url") throw new Error("A second connection needs TEST_DATABASE_URL");
  const { connect, pgAdapter } = await import("../../scripts/db/connect");
  const client = await connect(testUrl);
  await client.query(`set search_path to "${t.schema}", public`);
  return { db: pgAdapter(client), close: () => client.end() };
}

export async function openTestDb(): Promise<TestDb> {
  return testDbKind === "url" ? fromUrl() : pglite();
}

/** Whether a usable test database exists; logs why not otherwise. */
export async function testDbAvailable(): Promise<boolean> {
  try {
    const t = await openTestDb();
    await t.db.exec("create extension if not exists btree_gist");
    await t.close();
    return true;
  } catch (error) {
    console.warn(
      `Skipping integration tests: no test database available (${testDbKind}). ` +
        `Set TEST_DATABASE_URL to a disposable database. Reason: ${(error as Error).message}`,
    );
    return false;
  }
}
