import pg from "pg";
import type { SqlClient } from "./migrator";

/**
 * Opens a TLS connection to the Postgres database behind `connectionString`.
 * Any ssl* query parameters in the string are removed so that the TLS
 * settings below always apply.
 */
export async function connect(connectionString: string): Promise<pg.Client> {
  const url = new URL(connectionString);
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith("ssl")) url.searchParams.delete(key);
  }

  const client = new pg.Client({
    connectionString: url.toString(),
    // Supabase's pooler presents a certificate signed by Supabase's own
    // certificate authority, which Node does not trust by default. The
    // connection is encrypted; see README "Decisions".
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
    application_name: "gig-booking-db-scripts",
  });
  await client.connect();
  return client;
}

/** Adapts a node-postgres client to the small interface the migrator uses. */
export function pgAdapter(client: pg.Client): SqlClient {
  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const result = await client.query(sql, params as unknown[] | undefined);
      return { rows: result.rows as T[] };
    },
    async exec(sql: string) {
      // Without parameters node-postgres uses the simple query protocol,
      // which runs a file containing several statements.
      await client.query(sql);
    },
  };
}
