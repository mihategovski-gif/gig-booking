// Reviews page (plan section 9.1): heading, average rating with stars and
// count, review cards (approved reviews only, newest first) and the social
// links strip. Reads the published_reviews and review_stats views on each
// request, so a review shows as soon as the artist approves it.
import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ReviewCard } from "@/components/site/review-card";
import { SocialLinks } from "@/components/site/social-links";
import { Stars } from "@/components/site/stars";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { routing, type Locale } from "@/i18n/routing";
import { loadPublishedReviews } from "@/lib/reviews-data";
import { loadSiteConfig } from "@/lib/site-data";

export async function generateMetadata({ params }: PageProps<"/[locale]/reviews">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "Reviews" });
  return { title: t("metaTitle"), description: t("metaDescription") };
}

async function ReviewList({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Reviews" });
  const c = await getTranslations({ locale, namespace: "Calendar" });
  let data;
  let config;
  try {
    [data, config] = await Promise.all([loadPublishedReviews(), loadSiteConfig()]);
  } catch (error) {
    console.error(`reviews page: unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return (
      <p role="alert" className="mt-8 text-text-secondary">
        {t("loadError")}
      </p>
    );
  }
  const { reviews, stats } = data;

  if (stats.count === 0 || reviews.length === 0) {
    return (
      <p className="mt-8 text-lg text-text-secondary" data-testid="no-reviews">
        {t("none")}
      </p>
    );
  }

  const ctx = { zone: config.settings.timezone, acts: config.acts };
  const average = (stats.average ?? 0).toFixed(1).replace(".", c("decimalSeparator"));
  return (
    <>
      <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="review-stats">
        <span className="font-display text-5xl">{average}</span>
        <span>
          <Stars rating={stats.average ?? 0} label={null} />
          <span className="block text-text-secondary">
            {t("average", { average })} · {t("count", { count: stats.count })}
          </span>
        </span>
      </div>
      <h2 className="sr-only">{t("list")}</h2>
      <ul className="mt-10 grid gap-6 md:grid-cols-2">
        {reviews.map((review) => (
          <li key={review.id}>
            <ReviewCard review={review} locale={locale} ctx={ctx} />
          </li>
        ))}
      </ul>
    </>
  );
}

export default async function ReviewsPage({ params }: PageProps<"/[locale]/reviews">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("Reviews");

  return (
    <>
      <SiteHeader locale={locale} path="/reviews" />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pt-10 sm:pt-14">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
        <h1 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">{t("heading")}</h1>
        <p className="mt-4 max-w-2xl text-lg text-text-secondary">{t("intro")}</p>

        <Suspense fallback={<div className="mt-8 h-64 rounded-card border border-divider bg-surface" aria-hidden="true" />}>
          <ReviewList locale={locale} />
        </Suspense>

        <section aria-labelledby="social-heading" className="mt-16 rounded-card border border-divider p-6" data-testid="social-strip">
          <h2 id="social-heading" className="font-display text-2xl">
            {t("socialHeading")}
          </h2>
          <p className="mt-2 text-text-secondary">{t("socialIntro")}</p>
          <div className="mt-4">
            <Suspense fallback={null}>
              <SocialLinks locale={locale} variant="strip" />
            </Suspense>
          </div>
        </section>
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}
