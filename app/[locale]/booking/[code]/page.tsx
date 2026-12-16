// Booking status page (plan section 9.1): heading by status, an explanation,
// a ticket-style card (code, status, acts, date, time and length, event type,
// venue), the artist's message, and the email address used with a line on what
// to do if it is wrong (edge case 10). Private: noindex. Anyone with the code
// sees only what GET /api/bookings/[code] returns.
//
// While the client may still change the booking online, "Cancel or change"
// emails them a one-time link to the manage page (plan section 24); after the
// deadline the page gives the contact details instead.
import type { Metadata } from "next";
import { DateTime } from "luxon";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { ChangeRequest } from "@/components/booking/change-request";
import { SiteFooter } from "@/components/site-footer";
import { ContactDetails } from "@/components/site/contact-details";
import { SiteHeader } from "@/components/site-header";
import { Link } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import type { BookingStatus } from "@/lib/availability";
import { normaliseCode, publicBooking, type PublicBooking } from "@/lib/booking-status";
import { loadPublicBooking } from "@/lib/booking-status-data";
import { CHANGE_LINK_MINUTES, clientOptions } from "@/lib/client-changes";
import { bookingFormatter } from "@/lib/email-templates";
import { privatePageMetadata } from "@/lib/seo-metadata";
import { loadSiteConfig } from "@/lib/site-data";

export async function generateMetadata({ params }: PageProps<"/[locale]/booking/[code]">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  return privatePageMetadata(locale, "status");
}

const PILL: Record<BookingStatus, string> = {
  pending: "border-accent text-accent",
  accepted: "border-accent bg-accent text-bg",
  declined: "border-muted text-text-secondary",
  cancelled: "border-muted text-text-secondary",
  expired: "border-muted text-text-secondary",
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-3 sm:grid-cols-[10rem_1fr] sm:gap-4">
      <dt className="text-sm text-text-secondary">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Message({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <div className="mt-10 max-w-2xl">
      <h1 className="font-display text-3xl leading-tight sm:text-5xl">{heading}</h1>
      <div className="mt-4 text-text-secondary">{children}</div>
    </div>
  );
}

async function StatusContent({ locale, code: rawCode }: { locale: Locale; code: string }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Status" });
  const code = normaliseCode(rawCode);

  let booking: PublicBooking | null = null;
  let config;
  try {
    const row = code ? await loadPublicBooking(code) : null;
    if (row) {
      booking = publicBooking(row, DateTime.utc());
      config = await loadSiteConfig();
    }
  } catch (error) {
    console.error(`booking status page: unavailable (${error instanceof Error ? error.name : "unknown error"})`);
    return (
      <Message heading={t("label")}>
        <p role="alert">{t("loadError")}</p>
      </Message>
    );
  }
  if (!booking || !config) {
    return (
      <Message heading={t("notFoundHeading")}>
        <p>{t("notFound")}</p>
      </Message>
    );
  }

  const f = bookingFormatter(locale, { zone: config.settings.timezone, acts: config.acts });
  const status = booking.status;
  // A booking the client cancelled, or a request they withdrew, says so.
  const wording = status === "cancelled" && booking.cancelledBy === "client" ? (booking.withdrawn ? "withdrawn" : "cancelledByClient") : status;
  const options = clientOptions(
    { status, start: booking.start, expiresAt: booking.answerBy ?? booking.start, email: booking.email },
    DateTime.utc(),
    config.settings,
  );
  const lastDate = options.lastChangeDate ? f.dateLong(DateTime.fromISO(options.lastChangeDate, { zone: config.settings.timezone })) : null;
  const contact = { email: config.settings.contactEmail, phone: config.settings.contactPhone };

  return (
    <>
      <p className="mt-10 text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
      <h1 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">{t(`heading.${wording}`)}</h1>
      <p className="mt-4 max-w-2xl text-lg text-text-secondary">
        {t(`intro.${wording}`, { deadline: booking.answerBy ? f.dateAtTime(booking.answerBy) : "" })}
      </p>
      {status === "pending" && <p className="mt-2 max-w-2xl font-semibold">{t("notConfirmed")}</p>}

      <section aria-labelledby="ticket-heading" className="mt-8 max-w-2xl rounded-card border border-divider bg-surface" data-testid="booking-ticket">
        <h2 id="ticket-heading" className="sr-only">
          {t("ticket")}
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-4 p-6">
          <div>
            <p className="text-sm text-text-secondary">{t("code")}</p>
            <p className="mt-1 font-mono text-2xl tracking-widest" data-testid="booking-code">
              {booking.code}
            </p>
          </div>
          <p>
            <span className="sr-only">{t("status")}: </span>
            <span className={`inline-flex min-h-8 items-center rounded-full border px-3 text-sm font-semibold ${PILL[status]}`} data-testid="status-pill">
              {t(`pill.${status}`)}
            </span>
          </p>
        </div>
        {/* Ticket perforation */}
        <div aria-hidden="true" className="relative border-t-2 border-dashed border-divider">
          <span className="absolute -left-3 -top-3 h-6 w-6 rounded-full border border-divider bg-bg" />
          <span className="absolute -right-3 -top-3 h-6 w-6 rounded-full border border-divider bg-bg" />
        </div>
        <dl className="divide-y divide-divider px-6 py-3">
          <Row label={t("acts")}>{f.acts(booking.actIds)}</Row>
          <Row label={t("date")}>{f.dateLong(booking.start)}</Row>
          <Row label={t("time")}>
            {f.timeRange(booking.start, booking.end)} <span className="text-text-secondary">({f.hours(booking.start, booking.end)})</span>
          </Row>
          <Row label={t("eventType")}>{booking.eventType}</Row>
          <Row label={t("venue")}>{booking.venueName}</Row>
        </dl>
      </section>

      {booking.artistMessage && (
        <section aria-labelledby="message-heading" className="mt-6 max-w-2xl rounded-card border border-divider p-6">
          <h2 id="message-heading" className="text-sm text-text-secondary">
            {t("artistMessage")}
          </h2>
          <p className="mt-2 whitespace-pre-line">{booking.artistMessage}</p>
        </section>
      )}

      <div className="mt-8 max-w-2xl space-y-3 text-text-secondary">
        {booking.email && (
          <p data-testid="email-used">
            {t.rich("emailUsed", { email: booking.email, strong: (chunks) => <strong className="break-all text-text">{chunks}</strong> })}
          </p>
        )}
        <p>{t("wrongEmail")}</p>
        <ContactDetails locale={locale} {...contact} />
        {(status === "pending" || status === "accepted") && <p>{t("keepLink")}</p>}
      </div>

      {booking.email && (options.canCancel || options.canWithdraw) && (
        <ChangeRequest
          code={booking.code}
          email={booking.email}
          mode={options.canCancel ? "accepted" : "pending"}
          lastDate={lastDate}
          minutes={CHANGE_LINK_MINUTES}
        />
      )}
      {status === "accepted" && booking.email && !options.canCancel && booking.start > DateTime.utc() && lastDate && (
        <section className="mt-8 max-w-2xl rounded-card border border-divider p-6" data-testid="change-too-late">
          <h2 className="font-display text-2xl">{t("change.heading")}</h2>
          <p className="mt-2 text-text-secondary">{t("change.tooLate", { date: lastDate })}</p>
          <ContactDetails locale={locale} {...contact} className="mt-3 text-text-secondary" />
        </section>
      )}

      {(status === "declined" || status === "expired" || status === "cancelled") && (
        <Link href="/book" className="mt-8 inline-flex min-h-12 items-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110">
          {t("bookAgain")}
        </Link>
      )}
    </>
  );
}

async function StatusPage({ params }: { params: PageProps<"/[locale]/booking/[code]">["params"] }) {
  const { locale, code } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      <SiteHeader locale={locale} path={`/booking/${encodeURIComponent(code)}`} />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4">
        <StatusContent locale={locale} code={code} />
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}

export default function BookingStatusPage({ params }: PageProps<"/[locale]/booking/[code]">) {
  // The code is only known at request time, so the whole page streams in.
  return (
    <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
      <StatusPage params={params} />
    </Suspense>
  );
}
