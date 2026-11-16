// npm run db:status — lists applied and pending migrations. Changes nothing.
import { connectToDatabase, MIGRATIONS_DIR, runScript } from "./cli";
import { pgAdapter } from "./connect";
import { migrationStatus } from "./migrator";

runScript(async () => {
  const client = await connectToDatabase();
  try {
    const status = await migrationStatus(pgAdapter(client), MIGRATIONS_DIR);

    if (!status.trackingTableExists) {
      console.log("schema_migrations does not exist yet (run npm run db:setup).");
    }

    console.log("\nApplied:");
    if (status.applied.length === 0) console.log("  (none)");
    for (const row of status.applied) {
      const when = new Date(row.applied_at).toISOString();
      const flag = status.changed.includes(row.filename)
        ? "  CHANGED SINCE APPLIED"
        : status.missing.includes(row.filename)
          ? "  FILE MISSING"
          : "";
      console.log(`  ${row.filename}  ${when}${flag}`);
    }

    console.log("\nPending:");
    if (status.pending.length === 0) console.log("  (none)");
    for (const name of status.pending) {
      const note = status.wouldBaseline && name === "0001_init.sql" ? "  (schema exists: would be baselined, not run)" : "";
      console.log(`  ${name}${note}`);
    }

    if (status.changed.length > 0 || status.missing.length > 0) {
      throw new Error("Applied migrations were edited or deleted. See the list above.");
    }
  } finally {
    await client.end();
  }
});
