// npm run db:migrate — applies pending migrations in supabase/migrations.
import { connectToDatabase, runMigrations, runScript } from "./cli";

runScript(async () => {
  const client = await connectToDatabase();
  try {
    await runMigrations(client);
  } finally {
    await client.end();
  }
});
