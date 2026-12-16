// Loads .env.local (and the other Next.js env files) for the database scripts,
// and helpers that never reveal secret values.
import { loadEnvConfig } from "@next/env";

const silent = { info: () => {}, error: () => {} };
loadEnvConfig(process.cwd(), true, silent);

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is missing or empty in .env.local.`);
  }
  return value;
}

/** The host part of a connection string, safe to print. */
export function describeHost(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    return url.port ? `${url.hostname}:${url.port}` : url.hostname;
  } catch {
    return "(unparseable connection string)";
  }
}

/** Removes any trace of secret values from a message before it is printed. */
export function redact(message: string): string {
  const secrets = [
    process.env.DATABASE_URL,
    process.env.TEST_DATABASE_URL,
    process.env.SUPABASE_SECRET_KEY,
    process.env.GMAIL_APP_PASSWORD,
    process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, ""),
  ].filter((s): s is string => !!s && s.length > 0);

  for (const raw of [process.env.DATABASE_URL, process.env.TEST_DATABASE_URL]) {
    if (!raw) continue;
    try {
      const url = new URL(raw);
      if (url.password) {
        secrets.push(url.password, decodeURIComponent(url.password));
      }
    } catch {
      // ignore
    }
  }

  let out = message;
  for (const secret of secrets.sort((a, b) => b.length - a.length)) {
    if (secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  return out;
}
