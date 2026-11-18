// Argument parsing and checks for npm run calendar:set. Pure, so it can be tested.

// Calendar IDs look like email addresses: name@gmail.com, ...@group.calendar.google.com
const CALENDAR_ID = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

export function parseArgs(argv: string[]): { blocking?: string[]; gigs?: string } {
  const out: { blocking?: string[]; gigs?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === "--blocking") {
      out.blocking = [...(out.blocking ?? []), ...value.split(",").map((s) => s.trim()).filter(Boolean)];
    } else if (flag === "--gigs") {
      out.gigs = value.trim();
    } else {
      throw new Error(`Unknown option ${flag}. Use --blocking <id> and --gigs <id>.`);
    }
  }
  return out;
}

export function validate(blocking: string[], gigs: string): void {
  for (const id of [...blocking, gigs]) {
    if (!CALENDAR_ID.test(id)) {
      throw new Error(
        `"${id}" does not look like a Google calendar ID. Find it in Google Calendar on a computer: ` +
          `Settings > the calendar > Integrate calendar > Calendar ID (it looks like an email address).`,
      );
    }
  }
  if (blocking.length === 0) throw new Error("Give at least one blocking calendar with --blocking.");
  if (new Set(blocking).size !== blocking.length) throw new Error("A blocking calendar is listed twice.");
  if (blocking.includes(gigs)) {
    throw new Error("The Gigs calendar must be a separate calendar, not one of the blocking calendars.");
  }
}
