// Netlify scheduled function: calls the hourly job route on the live site
// (plan section 8.3). Netlify runs scheduled functions only on the published
// production deploy, and gives them 30 seconds, so this only sends the request;
// the route does the work. The job is safe to run twice, so a missed or
// repeated hour does no harm.
//
// Needs APP_URL and CRON_SECRET in the Netlify environment variables
// (DEPLOYMENT.md, milestone 14). Logs only the HTTP status, never the secret or the report.

export default async function hourly(): Promise<void> {
  const base = (process.env.APP_URL || process.env.URL || "").trim().replace(/\/+$/, "");
  const secret = process.env.CRON_SECRET?.trim();
  if (!base || !secret) {
    console.error("hourly: APP_URL or CRON_SECRET is not set; the job did not run");
    return;
  }
  try {
    const res = await fetch(`${base}/api/cron/hourly`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(25_000),
    });
    console.log(`hourly: job answered HTTP ${res.status}`);
  } catch (error) {
    console.error(`hourly: the job could not be reached (${error instanceof Error ? error.name : "error"})`);
  }
}

export const config = { schedule: "@hourly" };
