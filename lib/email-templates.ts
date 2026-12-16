// Email templates (plan section 10). Each returns a subject, a plain-text body
// and an HTML body. All wording comes from the message files; every value a
// client typed is escaped before it goes into HTML.
//
// Client emails are in the booking's locale; the artist's emails in Macedonian.

import { DateTime } from "luxon";
import { createTranslator } from "next-intl";
import en from "@/messages/en.json";
import mk from "@/messages/mk.json";
import type { Enquiry } from "./enquiries";
import type { AdminReview } from "./reviews";
import { formatSlotLabel } from "./time";
import type { Act, ActId } from "./types";

export type Locale = "mk" | "en";

const MESSAGES = { mk, en } as const;

/** What the templates need to know about a booking. */
export interface BookingSummary {
  code: string;
  locale: Locale;
  actIds: ActId[];
  start: DateTime;
  end: DateTime;
  eventType: string;
  venueName: string;
  venueAddress: string | null;
  clientName: string;
  email: string | null;
  phone: string | null;
  guests: number | null;
  notes: string | null;
  expiresAt: DateTime;
}

export interface TemplateContext {
  /** Public base URL without a trailing slash, e.g. https://example.com */
  appUrl: string;
  /** Artist's timezone. */
  zone: string;
  acts: Pick<Act, "id" | "nameMk" | "nameEn">[];
  /**
   * The contact details from settings (plan section 24). Client emails show
   * them and use the email as Reply-To; empty ones are left out.
   */
  contact?: { email: string | null; phone: string | null };
}

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
  /** Client emails: where a reply goes (the contact email in settings). */
  replyTo?: string;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Translator plus the date, time and act formatting shared by emails and calendar events. */
export function bookingFormatter(locale: Locale, ctx: Pick<TemplateContext, "zone" | "acts">) {
  const t = createTranslator({ locale, messages: MESSAGES[locale] });
  const c = (key: string) => t(`Calendar.${key}` as never);

  const dateLong = (dt: DateTime) => {
    const d = dt.setZone(ctx.zone);
    return t("Calendar.dateLong" as never, {
      weekday: c(`weekdaysLong.${d.weekday}`),
      day: d.day,
      month: c(`months.${d.month}`),
      year: d.year,
    } as never);
  };
  const time = (dt: DateTime) => dt.setZone(ctx.zone).toFormat("HH:mm");
  const hours = (start: DateTime, end: DateTime) => {
    const h = Math.round((end.toMillis() - start.toMillis()) / 360_000) / 10; // one decimal
    return t("Book.hoursValue" as never, { hours: String(h).replace(".", c("decimalSeparator")) } as never);
  };
  // In the order of ctx.acts (settings order), whatever order the ids come in.
  const rank = (id: ActId) => {
    const i = ctx.acts.findIndex((a) => a.id === id);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  const acts = (ids: ActId[]) =>
    [...ids]
      .sort((a, b) => rank(a) - rank(b))
      .map((id) => {
        const act = ctx.acts.find((a) => a.id === id);
        return act ? (locale === "mk" ? act.nameMk : act.nameEn) : id;
      })
      .join(" + ");

  return {
    t: (key: string, values?: Record<string, string | number>) => t(key as never, values as never) as string,
    dateLong,
    time,
    timeRange: (start: DateTime, end: DateTime) => formatSlotLabel({ start, end }, ctx.zone),
    dateAtTime: (dt: DateTime) => t("Emails.common.dateAtTime" as never, { date: dateLong(dt), time: time(dt) } as never) as string,
    hours,
    /** A length in hours, e.g. "4 h" / "4 ч.". */
    hoursValue: (h: number) =>
      t("Book.hoursValue" as never, { hours: String(Math.round(h * 10) / 10).replace(".", c("decimalSeparator")) } as never) as string,
    acts,
  };
}

type Formatter = ReturnType<typeof bookingFormatter>;

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

type Block =
  | { kind: "p"; text: string; strong?: boolean }
  | { kind: "rows"; rows: [label: string, value: string][] }
  | { kind: "link"; label: string; url: string }
  | { kind: "small"; text: string };

function render(locale: Locale, subject: string, blocks: Block[], ctx?: Pick<TemplateContext, "contact">): EmailContent {
  const text = blocks
    .map((b) => {
      switch (b.kind) {
        case "p":
        case "small":
          return b.text;
        case "rows":
          return b.rows.map(([label, value]) => `${label}: ${value}`).join("\n");
        case "link":
          return `${b.label}:\n${b.url}`;
      }
    })
    .join("\n\n");

  const multiline = (s: string) => escapeHtml(s).replace(/\r?\n/g, "<br>");
  const body = blocks
    .map((b) => {
      switch (b.kind) {
        case "p":
          return `<p style="margin:0 0 16px;line-height:1.5">${b.strong ? `<strong>${multiline(b.text)}</strong>` : multiline(b.text)}</p>`;
        case "small":
          return `<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#5f5a66">${multiline(b.text)}</p>`;
        case "rows":
          return (
            `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border-collapse:collapse;width:100%">` +
            b.rows
              .map(
                ([label, value]) =>
                  `<tr><td style="padding:6px 12px 6px 0;vertical-align:top;color:#5f5a66;white-space:nowrap">${escapeHtml(label)}</td>` +
                  `<td style="padding:6px 0;vertical-align:top">${multiline(value)}</td></tr>`,
              )
              .join("") +
            `</table>`
          );
        case "link":
          return (
            `<p style="margin:8px 0 16px"><a href="${escapeHtml(b.url)}" ` +
            `style="display:inline-block;background:#F2A93B;color:#0E0D12;padding:12px 20px;border-radius:12px;text-decoration:none;font-weight:bold">` +
            `${escapeHtml(b.label)}</a></p>`
          );
      }
    })
    .join("\n");

  const html =
    `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin:0;padding:24px 12px;background:#f3ede2;font-family:Arial,Helvetica,sans-serif;font-size:16px;color:#1a1820">` +
    `<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;padding:24px">\n${body}\n</div></body></html>`;

  const replyTo = ctx?.contact?.email?.trim();
  return replyTo ? { subject, text, html, replyTo } : { subject, text, html };
}

/** The end of every client email: the contact details when set, the signature, the automatic-message note. */
function closing(f: Formatter, ctx: Pick<TemplateContext, "contact">): Block[] {
  const rows: [string, string][] = [];
  const email = ctx.contact?.email?.trim();
  const phone = ctx.contact?.phone?.trim();
  if (email) rows.push([f.t("Emails.common.contactEmail"), email]);
  if (phone) rows.push([f.t("Emails.common.contactPhone"), phone]);
  return [
    ...(rows.length > 0 ? [{ kind: "rows", rows } as Block] : []),
    { kind: "p", text: f.t("Emails.common.signature") },
    { kind: "small", text: f.t("Emails.common.automatic") },
  ];
}

function gigRows(f: Formatter, b: BookingSummary): [string, string][] {
  const rows: [string, string][] = [
    [f.t("Emails.common.code"), b.code],
    [f.t("Emails.common.acts"), f.acts(b.actIds)],
    [f.t("Emails.common.date"), f.dateLong(b.start)],
    [f.t("Emails.common.time"), f.timeRange(b.start, b.end)],
    [f.t("Emails.common.length"), f.hours(b.start, b.end)],
    [f.t("Emails.common.eventType"), b.eventType],
    [f.t("Emails.common.venue"), b.venueName],
  ];
  return rows;
}

export const statusUrl = (appUrl: string, b: Pick<BookingSummary, "locale" | "code">) => `${appUrl}/${b.locale}/booking/${b.code}`;
export const adminBookingUrl = (appUrl: string, code: string) => `${appUrl}/admin#booking-${code}`;

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** Client: request received. Summary, status page link, when to expect an answer. */
export function requestReceivedEmail(b: BookingSummary, ctx: TemplateContext): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  return render(b.locale, f.t("Emails.requestReceived.subject", { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t("Emails.requestReceived.intro") },
    { kind: "p", text: f.t("Emails.requestReceived.notConfirmed"), strong: true },
    { kind: "rows", rows: gigRows(f, b) },
    { kind: "p", text: f.t("Emails.requestReceived.answerBy", { deadline: f.dateAtTime(b.expiresAt) }) },
    { kind: "link", label: f.t("Emails.requestReceived.statusLink"), url: statusUrl(ctx.appUrl, b) },
    { kind: "p", text: f.t("Emails.requestReceived.wrongDetails") },
    ...closing(f, ctx),
  ], ctx);
}

/** Artist (always Macedonian): new request, with everything needed to decide and a link to admin. */
export function newRequestArtistEmail(b: BookingSummary, ctx: TemplateContext): EmailContent {
  const f = bookingFormatter("mk", ctx);
  const rows = gigRows(f, b);
  rows.push([f.t("Emails.common.venueAddress"), b.venueAddress ?? "–"]);
  if (b.guests != null) rows.push([f.t("Emails.common.guests"), String(b.guests)]);
  rows.push(
    [f.t("Emails.common.clientName"), b.clientName],
    [f.t("Emails.common.email"), b.email ?? "–"],
    [f.t("Emails.common.phone"), b.phone ?? "–"],
  );
  if (b.notes) rows.push([f.t("Emails.common.notes"), b.notes]);

  return render("mk", f.t("Emails.newRequest.subject", { acts: f.acts(b.actIds), date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.newRequest.intro") },
    { kind: "rows", rows },
    { kind: "p", text: f.t("Emails.newRequest.answerBy", { deadline: f.dateAtTime(b.expiresAt) }) },
    { kind: "link", label: f.t("Emails.newRequest.adminLink"), url: adminBookingUrl(ctx.appUrl, b.code) },
    { kind: "small", text: f.t("Emails.newRequest.adminNote") },
  ]);
}

/** Client: the request lapsed without an answer; link to book again. */
export function requestExpiredEmail(b: BookingSummary, ctx: TemplateContext): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  return render(b.locale, f.t("Emails.requestExpired.subject", { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t("Emails.requestExpired.intro") },
    { kind: "rows", rows: gigRows(f, b) },
    { kind: "link", label: f.t("Emails.requestExpired.bookAgain"), url: `${ctx.appUrl}/${b.locale}/book` },
    ...closing(f, ctx),
  ], ctx);
}

/** Adds the artist's message, when there is one, as its own block. */
function artistMessageBlocks(f: Formatter, key: string, message: string | null | undefined): Block[] {
  const text = message?.trim();
  return text ? [{ kind: "rows", rows: [[f.t(key), text]] }] : [];
}

/** Client: the artist accepted the request (plan section 10). */
export function bookingAcceptedEmail(b: BookingSummary, ctx: TemplateContext, message: string | null): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  return render(b.locale, f.t("Emails.accepted.subject", { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t("Emails.accepted.intro"), strong: true },
    { kind: "rows", rows: gigRows(f, b) },
    ...artistMessageBlocks(f, "Emails.accepted.message", message),
    { kind: "link", label: f.t("Emails.accepted.statusLink"), url: statusUrl(ctx.appUrl, b) },
    { kind: "p", text: f.t("Emails.accepted.contact") },
    ...closing(f, ctx),
  ], ctx);
}

/** Client: the artist declined the request. */
export function bookingDeclinedEmail(b: BookingSummary, ctx: TemplateContext, message: string | null): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  return render(b.locale, f.t("Emails.declined.subject", { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t("Emails.declined.intro") },
    { kind: "rows", rows: gigRows(f, b) },
    ...artistMessageBlocks(f, "Emails.declined.message", message),
    { kind: "link", label: f.t("Emails.declined.bookAgain"), url: `${ctx.appUrl}/${b.locale}/book` },
    ...closing(f, ctx),
  ], ctx);
}

/**
 * Client: a pending or accepted booking was cancelled. By the artist, or at
 * the client's request (`byClient`: online, or by phone with "At the
 * client's request"); `withdrawn` when it was a pending request.
 */
export function bookingCancelledEmail(
  b: BookingSummary,
  ctx: TemplateContext,
  message: string | null,
  opts: { byClient?: boolean; withdrawn?: boolean } = {},
): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  const variant = opts.byClient ? (opts.withdrawn ? "withdrawnByClient" : "cancelledByClient") : "cancelled";
  return render(b.locale, f.t(`Emails.${variant}.subject`, { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t(`Emails.${variant}.intro`), strong: true },
    { kind: "rows", rows: gigRows(f, b) },
    ...artistMessageBlocks(f, "Emails.cancelled.message", message),
    { kind: "p", text: f.t("Emails.cancelled.contact") },
    ...closing(f, ctx),
  ], ctx);
}

/**
 * Client: a gig the artist added by hand (plan sections 10 and 19). Sent only
 * when the artist ticks "Email a confirmation to the client" and the gig has
 * an email address.
 */
export function manualGigConfirmationEmail(b: BookingSummary, ctx: TemplateContext): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  const rows = gigRows(f, b);
  rows[0] = [f.t("Emails.manualGig.code"), b.code];
  return render(b.locale, f.t("Emails.manualGig.subject", { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t("Emails.manualGig.intro"), strong: true },
    { kind: "rows", rows },
    { kind: "link", label: f.t("Emails.manualGig.statusLink"), url: statusUrl(ctx.appUrl, b) },
    { kind: "p", text: f.t("Emails.manualGig.contact") },
    ...closing(f, ctx),
  ], ctx);
}

/**
 * Client: the gig moved. Shows the old and the new time; `b` already has the
 * new times. `byClient`: the client moved it online (section 24); then the
 * email also says until when it can be changed again.
 */
export function timeChangedEmail(
  b: BookingSummary,
  ctx: TemplateContext,
  previous: { start: DateTime; end: DateTime },
  opts: { byClient?: boolean; lastChangeDate?: string | null } = {},
): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  const when = (start: DateTime, end: DateTime) => `${f.dateLong(start)}, ${f.timeRange(start, end)}`;
  const lastDay = opts.byClient && opts.lastChangeDate ? f.dateLong(DateTime.fromISO(opts.lastChangeDate, { zone: ctx.zone })) : null;
  return render(b.locale, f.t("Emails.timeChanged.subject", { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t(opts.byClient ? "Emails.timeChanged.introByClient" : "Emails.timeChanged.intro"), strong: true },
    {
      kind: "rows",
      rows: [
        [f.t("Emails.timeChanged.previous"), when(previous.start, previous.end)],
        [f.t("Emails.timeChanged.new"), when(b.start, b.end)],
      ],
    },
    { kind: "rows", rows: gigRows(f, b) },
    { kind: "link", label: f.t("Emails.timeChanged.statusLink"), url: statusUrl(ctx.appUrl, b) },
    ...(lastDay ? [{ kind: "p", text: f.t("Emails.timeChanged.changeUntil", { date: lastDay }) } as Block] : []),
    { kind: "p", text: f.t("Emails.timeChanged.contact") },
    ...closing(f, ctx),
  ], ctx);
}

/** Client: the private review link (plan sections 10 and 11), 24 hours after the gig. */
export function reviewRequestEmail(
  b: BookingSummary,
  ctx: TemplateContext,
  link: { url: string; validUntil: DateTime },
): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  return render(b.locale, f.t("Emails.reviewRequest.subject", { date: f.dateLong(b.start) }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
    { kind: "p", text: f.t("Emails.reviewRequest.intro") },
    { kind: "rows", rows: gigRows(f, b) },
    { kind: "link", label: f.t("Emails.reviewRequest.link"), url: link.url },
    { kind: "p", text: f.t("Emails.reviewRequest.private", { deadline: f.dateAtTime(link.validUntil) }) },
    { kind: "p", text: f.t("Emails.reviewRequest.public") },
    ...closing(f, ctx),
  ], ctx);
}

/** "★★★★☆ (4/5)" */
export function starsText(rating: number): string {
  const n = Math.max(0, Math.min(5, Math.round(rating)));
  return `${"★".repeat(n)}${"☆".repeat(5 - n)} (${n}/5)`;
}

export const adminReviewUrl = (appUrl: string, id: string) => `${appUrl}/admin/reviews#review-${id}`;

/** Artist (Macedonian): a client left a review; it waits for approval in admin. */
export function newReviewArtistEmail(r: AdminReview, ctx: TemplateContext): EmailContent {
  const f = bookingFormatter("mk", ctx);
  return render("mk", f.t("Emails.newReview.subject", { rating: r.rating, name: r.displayName }), [
    { kind: "p", text: f.t("Emails.newReview.intro"), strong: true },
    {
      kind: "rows",
      rows: [
        [f.t("Emails.newReview.rating"), starsText(r.rating)],
        [f.t("Emails.newReview.displayName"), r.displayName],
        [f.t("Emails.newReview.body"), r.body],
      ],
    },
    {
      kind: "rows",
      rows: [
        [f.t("Emails.common.code"), r.code],
        [f.t("Emails.common.clientName"), r.clientName],
        [f.t("Emails.common.acts"), f.acts(r.actIds)],
        [f.t("Emails.common.date"), f.dateLong(r.start)],
        [f.t("Emails.common.eventType"), r.eventType],
      ],
    },
    { kind: "link", label: f.t("Emails.newReview.adminLink"), url: adminReviewUrl(ctx.appUrl, r.id) },
    { kind: "small", text: f.t("Emails.newReview.adminNote") },
  ]);
}

/**
 * Artist (Macedonian): Google refused to read a calendar (plan sections 7.4
 * and 10). Says which calendar, why, and how to share it again.
 */
export function calendarAccessLostEmail(input: {
  appUrl: string;
  kind: "permission" | "not_found";
  calendarId: string | null;
  /** Which permission to grant, when it is known which calendar failed. */
  role: "blocking" | "gigs" | null;
  serviceAccountEmail: string;
}): EmailContent {
  const t = createTranslator({ locale: "mk", messages: MESSAGES.mk });
  const k = (key: string, values?: Record<string, string>) => t(`Emails.calendarAccessLost.${key}` as never, values as never) as string;
  const permission = k(input.role === "blocking" ? "permissionBlocking" : input.role === "gigs" ? "permissionGigs" : "permissionUnknown");
  return render("mk", k("subject"), [
    { kind: "p", text: k("intro", { calendar: input.calendarId ?? "?" }), strong: true },
    { kind: "p", text: k(input.kind === "permission" ? "reasonPermission" : "reasonNotFound") },
    { kind: "p", text: k("effect") },
    { kind: "p", text: k("howToFix") },
    { kind: "p", text: k("steps", { serviceAccount: input.serviceAccountEmail || "?", permission }) },
    { kind: "link", label: k("adminLink"), url: `${input.appUrl}/admin` },
    { kind: "small", text: k("onceADay") },
  ]);
}

// ---------------------------------------------------------------------------
// Enquiries (plan sections 10 and 23)
// ---------------------------------------------------------------------------

export const adminEnquiryUrl = (appUrl: string, id: string) => `${appUrl}/admin/enquiries#enquiry-${id}`;

/** The enquiry's own rows: what the client asked about. Optional fields that were left empty say so. */
function enquiryRows(f: Formatter, e: Enquiry, zone: string): [string, string][] {
  const none = f.t("Emails.enquiry.notGiven");
  return [
    [f.t("Emails.enquiry.desiredDate"), f.dateLong(DateTime.fromISO(e.desiredDate, { zone }))],
    [f.t("Emails.enquiry.preferredStart"), e.preferredStart ?? none],
    [f.t("Emails.common.length"), e.hours != null ? f.hoursValue(e.hours) : none],
    [f.t("Emails.common.acts"), e.actIds.length > 0 ? f.acts(e.actIds) : none],
  ];
}

/**
 * Client: the enquiry arrived. Says plainly that it is a question, not a
 * booking: nothing is held, and the artist replies directly (edge case 17).
 * No status link: an enquiry has no status page.
 */
export function enquiryReceivedEmail(e: Enquiry, ctx: TemplateContext): EmailContent {
  const f = bookingFormatter(e.locale, ctx);
  const date = f.dateLong(DateTime.fromISO(e.desiredDate, { zone: ctx.zone }));
  const rows = enquiryRows(f, e, ctx.zone);
  if (e.message) rows.push([f.t("Emails.enquiry.message"), e.message]);
  return render(e.locale, f.t("Emails.enquiryReceived.subject", { date }), [
    { kind: "p", text: f.t("Emails.common.greeting", { name: e.clientName }) },
    { kind: "p", text: f.t("Emails.enquiryReceived.intro") },
    { kind: "p", text: f.t("Emails.enquiryReceived.notABooking"), strong: true },
    { kind: "rows", rows },
    { kind: "p", text: f.t("Emails.enquiryReceived.reply") },
    ...closing(f, ctx),
  ], ctx);
}

/** Artist (Macedonian): a new enquiry, with everything needed to reply and a link to admin Enquiries. */
export function newEnquiryArtistEmail(e: Enquiry, ctx: TemplateContext): EmailContent {
  const f = bookingFormatter("mk", ctx);
  const date = f.dateLong(DateTime.fromISO(e.desiredDate, { zone: ctx.zone }));
  const rows = enquiryRows(f, e, ctx.zone);
  rows.push(
    [f.t("Emails.common.clientName"), e.clientName],
    [f.t("Emails.common.email"), e.email],
    [f.t("Emails.common.phone"), e.phone ?? f.t("Emails.enquiry.notGiven")],
    [f.t("Emails.enquiry.language"), f.t(`Emails.enquiry.locale.${e.locale}`)],
  );
  if (e.message) rows.push([f.t("Emails.enquiry.message"), e.message]);
  return render("mk", f.t("Emails.newEnquiry.subject", { date, name: e.clientName }), [
    { kind: "p", text: f.t("Emails.newEnquiry.intro") },
    { kind: "p", text: f.t("Emails.newEnquiry.notABooking"), strong: true },
    { kind: "rows", rows },
    { kind: "link", label: f.t("Emails.newEnquiry.adminLink"), url: adminEnquiryUrl(ctx.appUrl, e.id) },
    { kind: "small", text: f.t("Emails.newEnquiry.adminNote") },
  ]);
}

// ---------------------------------------------------------------------------
// Client cancel and reschedule (plan sections 10 and 24)
// ---------------------------------------------------------------------------

/**
 * Client: the one-time link to the manage page, sent from "Cancel or change"
 * on the status page. Valid 60 minutes; opening it changes nothing.
 */
export function changeLinkEmail(b: BookingSummary, ctx: TemplateContext, link: { url: string; validUntil: DateTime }): EmailContent {
  const f = bookingFormatter(b.locale, ctx);
  return render(
    b.locale,
    f.t("Emails.changeLink.subject", { date: f.dateLong(b.start) }),
    [
      { kind: "p", text: f.t("Emails.common.greeting", { name: b.clientName }) },
      { kind: "p", text: f.t("Emails.changeLink.intro") },
      { kind: "rows", rows: gigRows(f, b) },
      { kind: "link", label: f.t("Emails.changeLink.link"), url: link.url },
      { kind: "p", text: f.t("Emails.changeLink.validUntil", { time: f.time(link.validUntil) }) },
      { kind: "p", text: f.t("Emails.changeLink.notYou") },
      ...closing(f, ctx),
    ],
    ctx,
  );
}

/** Artist (Macedonian): the client cancelled their gig, or withdrew their request, online. */
export function clientCancelledArtistEmail(
  b: BookingSummary,
  ctx: TemplateContext,
  opts: { withdrawn: boolean; reason: string | null },
): EmailContent {
  const f = bookingFormatter("mk", ctx);
  const rows = gigRows(f, b);
  rows.push([f.t("Emails.common.clientName"), b.clientName], [f.t("Emails.common.phone"), b.phone ?? "–"]);
  const key = opts.withdrawn ? "Emails.clientWithdrew" : "Emails.clientCancelled";
  return render("mk", f.t(`${key}.subject`, { date: f.dateLong(b.start), name: b.clientName }), [
    { kind: "p", text: f.t(`${key}.intro`), strong: true },
    { kind: "rows", rows },
    { kind: "rows", rows: [[f.t("Emails.clientCancelled.reason"), opts.reason ?? f.t("Emails.clientCancelled.noReason")]] },
    { kind: "p", text: f.t("Emails.clientCancelled.calendar") },
    { kind: "link", label: f.t("Emails.clientCancelled.adminLink"), url: adminBookingUrl(ctx.appUrl, b.code) },
  ]);
}

/** Artist (Macedonian): the client moved their gig online. Old and new time. */
export function clientMovedArtistEmail(b: BookingSummary, ctx: TemplateContext, previous: { start: DateTime; end: DateTime }): EmailContent {
  const f = bookingFormatter("mk", ctx);
  const when = (start: DateTime, end: DateTime) => `${f.dateLong(start)}, ${f.timeRange(start, end)}`;
  const rows = gigRows(f, b);
  rows.push([f.t("Emails.common.clientName"), b.clientName], [f.t("Emails.common.phone"), b.phone ?? "–"]);
  return render("mk", f.t("Emails.clientMoved.subject", { date: f.dateLong(b.start), name: b.clientName }), [
    { kind: "p", text: f.t("Emails.clientMoved.intro"), strong: true },
    {
      kind: "rows",
      rows: [
        [f.t("Emails.timeChanged.previous"), when(previous.start, previous.end)],
        [f.t("Emails.timeChanged.new"), when(b.start, b.end)],
      ],
    },
    { kind: "rows", rows },
    { kind: "p", text: f.t("Emails.clientMoved.calendar") },
    { kind: "link", label: f.t("Emails.clientMoved.adminLink"), url: adminBookingUrl(ctx.appUrl, b.code) },
  ]);
}
