// Leave a review (plan sections 9.1 and 11): the gig summary and the review
// form, reached only from the private link in the review-request email.
// Friendly messages for links that are unknown, already used, too old, or
// whose gig was cancelled. Private: noindex.
import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { ReviewForm } from "@/components/review/review-form";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Link } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { bookingFormatter } from "@/lib/email-templates";
import type { ReviewLinkState } from "@/lib/reviews";
import { reviewService } from "@/lib/reviews-data";
import { loadSiteConfig } from "@/lib/site-data";

export async function generateMetadata({ params }: PageProps<"/[locale]/review/[token]">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "Review" });
  return { title: t("metaTitle"), description: t("metaDescription"), robots: { index: false, follow: false } };
}

function Message({ heading, children, testId }: { heading: string; children: ReactNode; testId: string }) {
  return (
    <div className="mt-10 max-w-2xl" data-testid={testId}>
      <h1 className="font-display text-3xl leading-tight sm:text-5xl">{heading}</h1>
      <div className="mt-4 text-text-secondary">{children}</div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[9rem_1fr] sm:gap-4">
      <dt className="text-sm text-text-secondary">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

async function ReviewContent({ locale, token }: { locale: Locale; token: string }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Review" });

  let state: ReviewLinkState;
  let config;
  try {
    state = await reviewService().linkState(token);
    if (state.valid) config = await loadSiteConfig();
  } catch (error) {
    console.error(`review page: unavailable (${error instanceof Error ? error.name : "unknown error"})`);
    return (
      <Message heading={t("heading")} testId="review-error">
        <p role="alert">{t("loadError")}</p>
      </Message>
    );
  }

  if (!state.valid || !config) {
    const used = !state.valid && state.reason === "used";
    return (
      <Message heading={used ? t("usedHeading") : t("invalidHeading")} testId={used ? "review-used" : "review-invalid"}>
        <p>{used ? t("used") : t("invalid")}</p>
        <Link href="/reviews" className="mt-6 inline-flex min-h-12 items-center rounded-button border border-accent px-5 font-semibold text-text hover:bg-accent hover:text-bg">
          {t("seeReviews")}
        </Link>
      </Message>
    );
  }

  const b = state.booking;
  const f = bookingFormatter(locale, { zone: config.settings.timezone, acts: config.acts });
  return (
    <>
      <p className="mt-10 text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
      <h1 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">{t("heading")}</h1>
      <p className="mt-4 max-w-2xl text-lg text-text-secondary">{t("intro")}</p>

      <section aria-labelledby="gig-heading" className="mt-8 max-w-2xl rounded-card border border-divider bg-surface p-6" data-testid="review-gig">
        <h2 id="gig-heading" className="text-sm text-text-secondary">
          {t("gig")}
        </h2>
        <dl className="mt-2 divide-y divide-divider">
          <Row label={t("acts")}>{f.acts(b.actIds)}</Row>
          <Row label={t("date")}>
            {f.dateLong(b.start)}, {f.timeRange(b.start, b.end)}
          </Row>
          <Row label={t("eventType")}>{b.eventType}</Row>
          <Row label={t("venue")}>{b.venueName}</Row>
        </dl>
      </section>

      <ReviewForm token={token} locale={locale} suggestedName={state.displayName} />
    </>
  );
}

async function ReviewPage({ params }: { params: PageProps<"/[locale]/review/[token]">["params"] }) {
  const { locale, token } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  return (
    <>
      {/* The language switch keeps the visitor on this page, so the link keeps working in the other language. */}
      <SiteHeader locale={locale} path={`/review/${encodeURIComponent(token)}`} />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4">
        <ReviewContent locale={locale} token={token} />
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}

export default function LeaveReviewPage({ params }: PageProps<"/[locale]/review/[token]">) {
  // The token is only known at request time, so the whole page streams in.
  return (
    <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
      <ReviewPage params={params} />
    </Suspense>
  );
}
