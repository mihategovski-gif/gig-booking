// sendEmail(): the only place that talks to the email provider (Resend), so the
// provider can be swapped (plan section 3). Templates live in email-templates.ts.
//
// Never logs recipients, subjects or bodies: they contain personal data.

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Resend drops a second send with the same key within 24 hours (safe retries). */
  idempotencyKey?: string;
}

export type EmailSender = (message: EmailMessage) => Promise<void>;

export type EmailErrorKind =
  /** RESEND_API_KEY or EMAIL_FROM missing. */
  | "not_configured"
  /**
   * The sending domain is not verified, so Resend only delivers to the address
   * of the Resend account itself. Any other recipient is refused.
   */
  | "recipient_not_allowed"
  /** The key is wrong or revoked. */
  | "auth"
  /** Anything else: network, rate limit, Resend outage, invalid sender. */
  | "other";

export class EmailError extends Error {
  constructor(
    message: string,
    readonly kind: EmailErrorKind,
    readonly status?: number,
  ) {
    super(message);
    this.name = "EmailError";
  }
}

const RESEND_URL = "https://api.resend.com/emails";

/** Maps a Resend error response to a kind. Resend's message names the account address, so it is not kept. */
export function classifyResendError(status: number, body: { name?: unknown; message?: unknown } | null): EmailError {
  const name = typeof body?.name === "string" ? body.name : "";
  const message = typeof body?.message === "string" ? body.message : "";
  if (status === 403 && /only send testing emails|verify a domain/i.test(message)) {
    return new EmailError(
      "Resend refused the recipient: until the sending domain is verified it only delivers to the Resend account's own address",
      "recipient_not_allowed",
      status,
    );
  }
  if (status === 401 || name === "missing_api_key" || name === "invalid_api_key" || name === "restricted_api_key") {
    return new EmailError(`Resend rejected the API key (${name || `HTTP ${status}`})`, "auth", status);
  }
  return new EmailError(`Resend could not send the email (${name || "error"}, HTTP ${status})`, "other", status);
}

/**
 * Test outbox: when EMAIL_OUTBOX_FILE is set and this is not a production
 * build, emails are appended to that file (one JSON object per line) instead
 * of being sent. The end-to-end tests start the dev server this way and read
 * the file. A production build (next build / next start, the host) ignores
 * the variable, so a stray setting can never swallow real emails.
 */
export function outboxFile(env: Record<string, string | undefined> = process.env): string | null {
  const file = env.EMAIL_OUTBOX_FILE?.trim();
  return file && env.NODE_ENV !== "production" ? file : null;
}

async function writeToOutbox(file: string, message: EmailMessage, from: string): Promise<void> {
  const { appendFile, mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  await mkdir(dirname(file), { recursive: true });
  const line = JSON.stringify({ at: new Date().toISOString(), from, ...message });
  await appendFile(file, `${line}\n`, "utf8");
}

export async function sendEmail(message: EmailMessage, fetchImpl: typeof fetch = fetch): Promise<void> {
  const outbox = outboxFile();
  if (outbox) return writeToOutbox(outbox, message, process.env.EMAIL_FROM?.trim() || "");

  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!key || !from) throw new EmailError("RESEND_API_KEY or EMAIL_FROM is not set", "not_configured");

  let res: Response;
  try {
    res = await fetchImpl(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new EmailError("Could not reach Resend", "other");
  }
  if (res.ok) return;
  const body = (await res.json().catch(() => null)) as { name?: unknown; message?: unknown } | null;
  throw classifyResendError(res.status, body);
}

/** A short, safe line for the server log: what failed, never to whom. */
export function describeEmailFailure(purpose: string, error: unknown): string {
  if (error instanceof EmailError) {
    return error.kind === "recipient_not_allowed"
      ? `email (${purpose}): not delivered. Resend only delivers to the Resend account's own address until the sending domain is verified`
      : `email (${purpose}): not sent (${error.kind}${error.status ? `, HTTP ${error.status}` : ""})`;
  }
  return `email (${purpose}): not sent (unexpected error)`;
}
