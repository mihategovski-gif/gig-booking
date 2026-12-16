// npm run cron:hourly
//   Runs the hourly job (plan section 12) once, here on this computer, with the
//   settings in .env.local: the same database, Google calendar and email
//   service as the site. No dev server needed. Real emails are sent (for
//   example "your request has lapsed"), exactly as on the live site.
//
// npm run cron:hourly -- --url https://your-site.netlify.app
//   Asks that site to run the job now, through POST /api/cron/hourly. Needs
//   CRON_SECRET in .env.local to match the one set on that site.
//
// Add --json to print the full report as JSON. Exits with 1 when a task failed
// or another run was still working. Prints booking codes and counts only.
import "../db/env";
import { runScript } from "../db/cli";
import { MIN_CRON_SECRET_LENGTH } from "../../lib/cron-api";
import type { JobReport, TaskResult } from "../../lib/cron";

function argValue(name: string): string | null {
  const i = process.argv.indexOf(name);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value, for example ${name} https://your-site.netlify.app`);
  return value;
}

function host(url: string | undefined): string {
  try {
    return new URL(url ?? "").host || "?";
  } catch {
    return "?";
  }
}

const codes = (list: string[]) => (list.length ? ` (${list.join(", ")})` : "");

function line<T>(title: string, t: TaskResult<T>, text: (v: T) => string): string {
  return `  ${title}: ${t.ok ? text(t as T) : `FAILED: ${t.error}`}`;
}

function describeReport(r: JobReport): string {
  const seconds = ((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000).toFixed(1);
  return [
    line("1. Expire lapsed requests", r.expire, (v) => `${v.expired.length} expired${codes(v.expired)}${v.more ? ", more next run" : ""}`),
    line(
      "2. Retry calendar writes",
      r.calendarRetry,
      (v) => `${v.fixed.length} fixed${codes(v.fixed)}, ${v.stillFailing.length} still failing${codes(v.stillFailing)}${v.more ? ", more next run" : ""}`,
    ),
    line("3. Compare the Gigs calendar", r.calendarCompare, (v) =>
      "skipped" in v
        ? "skipped, no Gigs calendar in settings"
        : `${v.checkedBookings} upcoming booking(s) and ${v.checkedEvents} event(s) checked; ` +
          `${v.flagged.length} newly flagged${codes(v.flagged.map((f) => `${f.code}: ${f.kind}`))}, ` +
          `${v.cleared.length} cleared${codes(v.cleared)}, ${v.stillFlagged} still flagged` +
          (v.unknownEvents ? `; ${v.unknownEvents} event(s) of deleted bookings left alone` : ""),
    ),
    line(
      "4. Send review requests",
      r.reviewRequests,
      (v) => `${v.sent.length} sent${codes(v.sent)}, ${v.failed.length} not sent, tried again next run${codes(v.failed)}${v.more ? ", more next run" : ""}`,
    ),
    line(
      "5. Delete old finished requests",
      r.retention,
      (v) => `${v.deleted.length} deleted${codes(v.deleted)} (declined, expired or cancelled, ended before ${v.cutoff.slice(0, 10)})`,
    ),
    line("6. Delete old closed enquiries", r.enquiryRetention, (v) => `${v.deleted} deleted (closed, received before ${v.cutoff.slice(0, 10)})`),
    // A site deployed before milestone 14 does not report this step.
    ...(r.rateLimits ? [line("Housekeeping: old rate-limit windows", r.rateLimits, (v) => `${v.deleted} deleted`)] : []),
    `  Took ${seconds} s. ${r.ok ? "Nothing failed." : "Something failed; see above."}`,
  ].join("\n");
}

async function runHere(): Promise<{ status: number; body: unknown }> {
  console.log(`Running the hourly job on this computer (Supabase project ${host(process.env.NEXT_PUBLIC_SUPABASE_URL)}) ...`);
  const { hourlyJob } = await import("../../lib/cron-data");
  const outcome = await hourlyJob().run();
  if (outcome.status === "already_running") return { status: 409, body: { error: "already_running" } };
  return { status: outcome.report.ok ? 200 : 500, body: outcome.report };
}

async function runRemote(base: string): Promise<{ status: number; body: unknown }> {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < MIN_CRON_SECRET_LENGTH) {
    throw new Error(
      `CRON_SECRET in .env.local is missing or shorter than ${MIN_CRON_SECRET_LENGTH} characters. ` +
        `Make one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))" ` +
        `and put the same value in .env.local and in the site's environment variables.`,
    );
  }
  const url = `${base.replace(/\/+$/, "")}/api/cron/hourly`;
  console.log(`Asking ${host(url)} to run the hourly job ...`);
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error(`Could not reach ${url}. Is the site running?`);
  }
  return { status: res.status, body: await res.json().catch(() => null) };
}

runScript(async () => {
  const url = argValue("--url");
  const { status, body } = url ? await runRemote(url) : await runHere();
  const report = body as JobReport | { error?: string } | null;

  if (process.argv.includes("--json")) console.log(JSON.stringify(body, null, 2));
  else if (report && "expire" in report) console.log(describeReport(report));

  if (status === 409) throw new Error("Another run of the job is still working. Try again in a few minutes.");
  if (status === 401) throw new Error("The site refused the secret: CRON_SECRET in .env.local differs from the site's.");
  if (status === 503 && report && "error" in report && report.error === "cron_not_configured") {
    throw new Error("The site has no CRON_SECRET (or one shorter than 32 characters) in its environment variables.");
  }
  if (status !== 200) throw new Error(`The job did not finish cleanly (HTTP ${status}).`);
});
