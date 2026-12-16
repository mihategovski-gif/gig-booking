// sendEmail(): the only place that talks to the email provider, so the
// provider can be swapped (plan section 3). Templates live in email-templates.ts.
// Resend by default; Gmail over SMTP when GMAIL_USER and GMAIL_APP_PASSWORD are
// set (owner's choice while there is no domain to verify in Resend, see README
// "Decisions").
//
// Never logs recipients, subjects or bodies: they contain personal data.

import { createHash } from "node:crypto";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Where replies go (client emails: the contact email in settings). */
  replyTo?: string;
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

// ---------------------------------------------------------------------------
// Gmail (SMTP with an app password)
// ---------------------------------------------------------------------------

/** The part of a nodemailer transport that sendEmail uses; tests pass a fake. */
export interface MailTransport {
  sendMail(mail: {
    from: string | { name: string; address: string };
    to: string;
    subject: string;
    text: string;
    html: string;
    replyTo?: string;
  }): Promise<unknown>;
}

/**
 * The Gmail account to send from, when both GMAIL_USER and GMAIL_APP_PASSWORD
 * are set; otherwise null and Resend is used. Google shows the app password in
 * four groups with spaces, so all whitespace is removed.
 */
export function gmailConfig(env: Record<string, string | undefined> = process.env): { user: string; pass: string } | null {
  const user = env.GMAIL_USER?.trim();
  const pass = env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  return user && pass ? { user, pass } : null;
}

let gmailTransport: { key: string; transport: MailTransport } | null = null;

/** One reusable SMTP connection setup per account, with the same 15-second limits as the Resend call. */
async function defaultGmailTransport(config: { user: string; pass: string }): Promise<MailTransport> {
  const key = `${config.user}:${config.pass}`;
  if (gmailTransport?.key !== key) {
    const nodemailer = await import("nodemailer");
    const transport = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: config.user, pass: config.pass },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 15_000,
    });
    gmailTransport = { key, transport };
  }
  return gmailTransport.transport;
}

/** The display name in EMAIL_FROM ("Bookings <x@y>" gives "Bookings"), or null. */
function displayName(from: string | undefined): string | null {
  const match = from?.trim().match(/^"?([^"<]*?)"?\s*<[^>]+>$/);
  const name = match?.[1]?.trim();
  return name ? name : null;
}

/**
 * Maps an SMTP failure to a kind. The server's text often names the recipient,
 * so only the error code and SMTP status are kept.
 */
export function classifySmtpError(error: unknown): EmailError {
  const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  const code = typeof e.code === "string" ? e.code : "";
  const status = typeof e.responseCode === "number" ? e.responseCode : undefined;
  if (code === "EAUTH" || status === 535 || status === 534) {
    return new EmailError("Gmail refused the sign-in: check GMAIL_USER and GMAIL_APP_PASSWORD (an app password, not the account password)", "auth");
  }
  const detail = [code, status ? `SMTP ${status}` : ""].filter(Boolean).join(", ");
  return new EmailError(`Gmail could not send the email${detail ? ` (${detail})` : ""}`, "other");
}

async function sendWithGmail(message: EmailMessage, config: { user: string; pass: string }, transport?: MailTransport): Promise<void> {
  // Gmail sends as the signed-in account whatever From says, so From is that address.
  const name = displayName(process.env.EMAIL_FROM);
  try {
    const smtp = transport ?? (await defaultGmailTransport(config));
    // Gmail has no idempotency key: a retried send may arrive twice.
    await smtp.sendMail({
      from: name ? { name, address: config.user } : config.user,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    });
  } catch (error) {
    throw classifySmtpError(error);
  }
}

// ---------------------------------------------------------------------------

/**
 * Sends one email: to the test outbox when it is set, else through Gmail when
 * it is configured, else through Resend.
 */
export async function sendEmail(message: EmailMessage, fetchImpl: typeof fetch = fetch, transport?: MailTransport): Promise<void> {
  const outbox = outboxFile();
  if (outbox) return writeToOutbox(outbox, message, process.env.EMAIL_FROM?.trim() || "");

  const gmail = gmailConfig();
  if (gmail) return sendWithGmail(message, gmail, transport);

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
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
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

/**
 * Sends the artist's notification to every ADMIN_EMAIL address (plan section
 * 8.2), one message per address: an address the provider refuses does not stop
 * the others, and no admin sees another's address. Each message gets its own
 * idempotency key, because Resend refuses a key reused for another recipient;
 * the key carries a short hash of the address, never the address. Never
 * throws: each failure is logged, without the address. Returns how many were
 * accepted.
 */
export async function sendToAdmins(
  send: EmailSender,
  admins: readonly string[],
  content: Omit<EmailMessage, "to" | "idempotencyKey">,
  idempotencyKey: string | undefined,
  purpose: string,
  log: (line: string) => void,
): Promise<number> {
  const sent = await Promise.all(
    admins.map(async (to) => {
      try {
        await send({
          to,
          ...content,
          ...(idempotencyKey ? { idempotencyKey: `${idempotencyKey}-${recipientTag(to)}` } : {}),
        });
        return true;
      } catch (error) {
        log(describeEmailFailure(purpose, error));
        return false;
      }
    }),
  );
  return sent.filter(Boolean).length;
}

/** 12 hex characters of the address's SHA-256: tells recipients apart in a key without naming them. */
function recipientTag(address: string): string {
  return createHash("sha256").update(address.trim().toLowerCase()).digest("hex").slice(0, 12);
}
