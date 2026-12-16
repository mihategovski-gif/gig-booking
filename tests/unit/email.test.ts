import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyResendError, describeEmailFailure, EmailError, gmailConfig, sendEmail, type MailTransport } from "@/lib/email";
import {
  escapeHtml,
  newRequestArtistEmail,
  requestExpiredEmail,
  requestReceivedEmail,
  type BookingSummary,
  type TemplateContext,
} from "@/lib/email-templates";

const ctx: TemplateContext = {
  appUrl: "https://booking.example.test",
  zone: "Europe/Skopje",
  acts: [
    { id: "piano", nameMk: "Пијано", nameEn: "Piano" },
  ],
};

const booking: BookingSummary = {
  code: "K7M2Q9XWTA",
  locale: "en",
  actIds: ["piano"],
  start: DateTime.fromISO("2027-06-12T18:00:00Z", { zone: "utc" }),
  end: DateTime.fromISO("2027-06-12T22:30:00Z", { zone: "utc" }),
  eventType: "Wedding <b>party</b>",
  venueName: "Lake & Hotel",
  venueAddress: "Quay 1, Ohrid",
  clientName: "Ana \"Ani\" Petrovska",
  email: "ana@example.com",
  phone: "+389 70 123 456",
  guests: 180,
  notes: "Line one\n<script>alert(1)</script>",
  expiresAt: DateTime.fromISO("2027-06-04T10:00:00Z", { zone: "utc" }),
};

describe("email templates", () => {
  it("client: request received, in English", () => {
    const m = requestReceivedEmail(booking, ctx);
    expect(m.subject).toBe("Your request has been received · Saturday, 12 June 2027");
    expect(m.text).toContain("Hello Ana \"Ani\" Petrovska,");
    expect(m.text).toContain("Request code: K7M2Q9XWTA");
    expect(m.text).toContain("Act: Piano");
    expect(m.text).toContain("Time: 20:00 – 00:30");
    expect(m.text).toContain("Length: 4.5 h");
    expect(m.text).toContain("You will get an answer by Friday, 4 June 2027 at 12:00 at the latest.");
    expect(m.text).toContain("https://booking.example.test/en/booking/K7M2Q9XWTA");
    expect(m.html).toContain('href="https://booking.example.test/en/booking/K7M2Q9XWTA"');
    expect(m.html).toContain('<html lang="en">');
    // No client details beyond the gig summary go back to the client.
    expect(m.text).not.toContain("+389");
  });

  it("client: request received, in Macedonian", () => {
    const m = requestReceivedEmail({ ...booking, locale: "mk" }, ctx);
    expect(m.subject).toBe("Вашето барање е примено · сабота, 12 јуни 2027");
    expect(m.text).toContain("Настап: Пијано");
    expect(m.text).toContain("Траење: 4,5 ч.");
    expect(m.text).toContain("https://booking.example.test/mk/booking/K7M2Q9XWTA");
    expect(m.html).toContain('<html lang="mk">');
  });

  it("artist: new request, always in Macedonian, with contact details and the admin link", () => {
    const m = newRequestArtistEmail(booking, ctx); // booking locale is en
    expect(m.subject).toBe("Ново барање: Пијано · сабота, 12 јуни 2027");
    for (const s of ["ana@example.com", "+389 70 123 456", "Quay 1, Ohrid", "Број на гости: 180", "Line one"]) {
      expect(m.text).toContain(s);
    }
    expect(m.text).toContain("https://booking.example.test/admin#booking-K7M2Q9XWTA");
    expect(m.text).toContain("Барањето го чува терминот до петок, 4 јуни 2027 во 12:00.");
  });

  it("client: request expired, with a link to book again", () => {
    const m = requestExpiredEmail(booking, ctx);
    expect(m.subject).toBe("Your request has lapsed · Saturday, 12 June 2027");
    expect(m.text).toContain("https://booking.example.test/en/book");
  });

  it("escapes everything the client typed in the HTML version", () => {
    for (const m of [requestReceivedEmail(booking, ctx), newRequestArtistEmail(booking, ctx)]) {
      expect(m.html).not.toContain("<script>");
      expect(m.html).not.toContain("<b>party</b>");
      expect(m.html).toContain("Wedding &lt;b&gt;party&lt;/b&gt;");
      expect(m.html).toContain("Lake &amp; Hotel");
    }
    expect(newRequestArtistEmail(booking, ctx).html).toContain("Line one<br>&lt;script&gt;");
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe("sendEmail (Resend)", () => {
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("EMAIL_FROM", "Bookings <onboarding@resend.dev>");
    // Gmail settings from .env.local must not turn these into real SMTP sends.
    vi.stubEnv("GMAIL_USER", "");
    vi.stubEnv("GMAIL_APP_PASSWORD", "");
    vi.stubEnv("EMAIL_OUTBOX_FILE", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const message = { to: "ana@example.com", subject: "S", text: "T", html: "<p>T</p>", idempotencyKey: "booking-1-x" };

  it("posts the message to Resend with the idempotency key", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: "e1" }), { status: 200 }));
    await sendEmail(message, fetchImpl as unknown as typeof fetch);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test_key");
    expect(headers["Idempotency-Key"]).toBe("booking-1-x");
    expect(JSON.parse(String(init.body))).toEqual({
      from: "Bookings <onboarding@resend.dev>",
      to: ["ana@example.com"],
      subject: "S",
      text: "T",
      html: "<p>T</p>",
    });
  });

  it("recognises Resend's test-mode refusal of other recipients without keeping the address", async () => {
    const body = {
      statusCode: 403,
      name: "validation_error",
      message: "You can only send testing emails to your own email address (owner@example.com). To send emails to other recipients, please verify a domain at resend.com/domains.",
    };
    const fetchImpl = async () => new Response(JSON.stringify(body), { status: 403 });
    const error = await sendEmail(message, fetchImpl as unknown as typeof fetch).catch((e) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect(error.kind).toBe("recipient_not_allowed");
    expect(error.message).not.toContain("owner@example.com");
    expect(describeEmailFailure("artist: new request", error)).toBe(
      "email (artist: new request): not delivered. Resend only delivers to the Resend account's own address until the sending domain is verified",
    );
  });

  it("classifies other failures", async () => {
    expect(classifyResendError(401, { name: "invalid_api_key" }).kind).toBe("auth");
    expect(classifyResendError(429, { name: "rate_limit_exceeded" }).kind).toBe("other");
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(sendEmail(message, offline as unknown as typeof fetch)).rejects.toMatchObject({ kind: "other" });
    vi.stubEnv("RESEND_API_KEY", "");
    await expect(sendEmail(message, offline as unknown as typeof fetch)).rejects.toMatchObject({ kind: "not_configured" });
  });
});

describe("sendEmail (Gmail)", () => {
  beforeEach(() => {
    vi.stubEnv("GMAIL_USER", "artist.bookings@gmail.com");
    vi.stubEnv("GMAIL_APP_PASSWORD", "abcd efgh ijkl mnop"); // as Google shows it, with spaces
    vi.stubEnv("EMAIL_FROM", "Bookings <onboarding@resend.dev>");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("EMAIL_OUTBOX_FILE", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const message = {
    to: "ana@example.com",
    subject: "S",
    text: "T",
    html: "<p>T</p>",
    replyTo: "contact@example.com",
    idempotencyKey: "booking-1-x",
  };

  /** A fake SMTP transport that records what it was given. */
  function fakeTransport(fail?: unknown) {
    const sent: Parameters<MailTransport["sendMail"]>[0][] = [];
    const transport: MailTransport = {
      async sendMail(mail) {
        if (fail) throw fail;
        sent.push(mail);
        return {};
      },
    };
    return { sent, transport };
  }

  it("is used when GMAIL_USER and GMAIL_APP_PASSWORD are both set; the password loses its spaces", () => {
    expect(gmailConfig()).toEqual({ user: "artist.bookings@gmail.com", pass: "abcdefghijklmnop" });
    vi.stubEnv("GMAIL_APP_PASSWORD", "  ");
    expect(gmailConfig()).toBeNull();
    vi.stubEnv("GMAIL_APP_PASSWORD", "abcdefghijklmnop");
    vi.stubEnv("GMAIL_USER", "");
    expect(gmailConfig()).toBeNull();
  });

  it("sends through Gmail, never Resend, from the Gmail address with EMAIL_FROM's display name", async () => {
    const fetchImpl = vi.fn();
    const { sent, transport } = fakeTransport();
    await sendEmail(message, fetchImpl as unknown as typeof fetch, transport);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(sent).toEqual([
      {
        from: { name: "Bookings", address: "artist.bookings@gmail.com" },
        to: "ana@example.com",
        subject: "S",
        text: "T",
        html: "<p>T</p>",
        replyTo: "contact@example.com",
      },
    ]);
  });

  it("uses the bare Gmail address when EMAIL_FROM has no display name or is empty", async () => {
    for (const from of ["onboarding@resend.dev", ""]) {
      vi.stubEnv("EMAIL_FROM", from);
      const { sent, transport } = fakeTransport();
      await sendEmail({ ...message, replyTo: undefined }, fetch, transport);
      expect(sent[0].from).toBe("artist.bookings@gmail.com");
      expect(sent[0]).not.toHaveProperty("replyTo");
    }
  });

  it("works without RESEND_API_KEY", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { sent, transport } = fakeTransport();
    await sendEmail(message, fetch, transport);
    expect(sent).toHaveLength(1);
  });

  it("a wrong app password is an auth error; nothing in the error names the recipient or the password", async () => {
    const smtpError = Object.assign(new Error("Invalid login: 535-5.7.8 Username and Password not accepted for ana@example.com"), {
      code: "EAUTH",
      responseCode: 535,
    });
    const error = await sendEmail(message, fetch, fakeTransport(smtpError).transport).catch((e) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect(error.kind).toBe("auth");
    expect(error.message).toMatch(/Gmail/);
    for (const secret of ["ana@example.com", "abcdefghijklmnop", "abcd efgh"]) expect(error.message).not.toContain(secret);
    expect(describeEmailFailure("client: accepted", error)).not.toContain("ana@example.com");
  });

  it("other SMTP failures (refused recipient, daily limit, timeout) are 'other', without the address", async () => {
    for (const smtpError of [
      Object.assign(new Error("Can't send mail - all recipients were rejected: 550 5.1.1 ana@example.com"), { code: "EENVELOPE", responseCode: 550 }),
      Object.assign(new Error("550 5.4.5 Daily user sending limit exceeded"), { code: "EMESSAGE", responseCode: 550 }),
      Object.assign(new Error("Connection timeout"), { code: "ETIMEDOUT" }),
      new Error("boom"),
    ]) {
      const error = await sendEmail(message, fetch, fakeTransport(smtpError).transport).catch((e) => e);
      expect(error).toBeInstanceOf(EmailError);
      expect(error.kind).toBe("other");
      expect(error.message).not.toContain("ana@example.com");
    }
  });

  it("the test outbox still comes first", async () => {
    const dir = await import("node:os").then((os) => os.tmpdir());
    const file = `${dir}/gig-booking-outbox-${process.pid}-${Date.now()}.jsonl`;
    vi.stubEnv("EMAIL_OUTBOX_FILE", file);
    const { sent, transport } = fakeTransport();
    await sendEmail(message, fetch, transport);
    expect(sent).toHaveLength(0);
    const { readFile, rm } = await import("node:fs/promises");
    expect(JSON.parse((await readFile(file, "utf8")).trim()).to).toBe("ana@example.com");
    await rm(file);
  });
});
