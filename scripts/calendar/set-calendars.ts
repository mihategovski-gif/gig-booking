// npm run calendar:set -- --blocking <id>[,<id>...] --gigs <id>
// npm run calendar:set            (no arguments: show the stored IDs, change nothing)
//
// Stores the Google calendar IDs in the single settings row, until the admin
// settings screen exists (milestone 6). Running it again with the same IDs
// changes nothing. It updates only these two columns and never deletes rows.
import "../db/env";
import { connectToDatabase, runScript } from "../db/cli";
import { parseArgs, validate } from "./args";

type CalendarRow = { blocking_calendar_ids: string[]; gigs_calendar_id: string | null };

function show(label: string, row: CalendarRow) {
  console.log(label);
  console.log(`  Blocking calendars: ${row.blocking_calendar_ids.length ? row.blocking_calendar_ids.join(", ") : "(none)"}`);
  console.log(`  Gigs calendar:      ${row.gigs_calendar_id ?? "(not set)"}`);
}

runScript(async () => {
  const args = parseArgs(process.argv.slice(2));
  if ((args.blocking === undefined) !== (args.gigs === undefined)) {
    throw new Error("Give both --blocking and --gigs.");
  }
  if (args.blocking !== undefined && args.gigs !== undefined) validate(args.blocking, args.gigs);

  const client = await connectToDatabase();
  try {
    const current = await client.query<CalendarRow>(
      "select blocking_calendar_ids, gigs_calendar_id from public.settings where id = true",
    );
    if (current.rows.length !== 1) throw new Error("The settings row is missing. Run npm run db:setup first.");

    if (args.blocking === undefined || args.gigs === undefined) {
      show("Stored calendar settings (nothing changed):", current.rows[0]);
      return;
    }

    const result = await client.query<CalendarRow>(
      `update public.settings
          set blocking_calendar_ids = $1::text[], gigs_calendar_id = $2, updated_at = now()
        where id = true
          and (blocking_calendar_ids is distinct from $1::text[] or gigs_calendar_id is distinct from $2)
        returning blocking_calendar_ids, gigs_calendar_id`,
      [args.blocking, args.gigs],
    );
    if (result.rows.length === 0) {
      show("Nothing changed: these calendars were already stored.", current.rows[0]);
    } else {
      show("Before:", current.rows[0]);
      show("Saved:", result.rows[0]);
      console.log("\nNext: npm run calendar:check");
    }
  } finally {
    await client.end();
  }
});
