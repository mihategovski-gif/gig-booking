import path from "node:path";
import type pg from "pg";
import { connect, pgAdapter } from "./connect";
import { describeHost, redact, requireEnv } from "./env";
import { migrate, type MigrateResult } from "./migrator";

export const MIGRATIONS_DIR = path.join(process.cwd(), "supabase", "migrations");

/** Connects to DATABASE_URL, printing only the host. */
export async function connectToDatabase(): Promise<pg.Client> {
  const url = requireEnv("DATABASE_URL");
  console.log(`Connecting to database host ${describeHost(url)} ...`);
  const client = await connect(url);
  // Never let a long-running statement hang a deploy.
  await client.query("set statement_timeout = '120s'");
  return client;
}

export async function runMigrations(client: pg.Client): Promise<MigrateResult> {
  const result = await migrate(pgAdapter(client), MIGRATIONS_DIR, {
    log: (line) => console.log(`  ${line}`),
  });
  if (result.applied.length === 0 && result.baselined.length === 0 && !result.createdTrackingTable) {
    console.log(`  Migrations: nothing to apply (${result.alreadyApplied.length} already applied).`);
  } else {
    console.log(
      `  Migrations: ${result.applied.length} applied, ${result.baselined.length} baselined, ` +
        `${result.alreadyApplied.length} already applied.`,
    );
  }
  return result;
}

/** Runs a script's main function with safe error output and exit code. */
export function runScript(main: () => Promise<void>): void {
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nError: ${redact(message)}`);
      process.exit(1);
    },
  );
}
