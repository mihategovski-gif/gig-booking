// Home page (plan section 9.1): top bar, hero with "Check availability" and
// "Hear the acts", a media area for the hero video, the two act cards, the
// first six published gallery items, the newest approved reviews, footer. Act
// cards link to the act pages and to the booking page with the act chosen.
// Structured data (JSON-LD) describes the artist (plan section 22).
import type { Metadata } from "next";
import { DateTime } from "luxon";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { GalleryView } from "@/components/site/gallery-view";
import { ActIcon } from "@/components/site/icons";
import { ReviewCard } from "@/components/site/review-card";
import { Stars } from "@/components/site/stars";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Link } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { publicGallery } from "@/lib/gallery-data";
import { loadPublishedReviews } from "@/lib/reviews-data";
import { artistJsonLd, isActPageId, jsonLdText, serviceAreaFor, siteBaseUrl } from "@/lib/seo";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { loadSiteConfig } from "@/lib/site-data";

/** Approved reviews shown on the home page, newest first (plan section 11, step 5). */
const HOME_REVIEWS = 3;
/** Published gallery items shown on the home page, in gallery order (plan section 21). */
const HOME_GALLERY = 6;

export async function generateMetadata({ params }: PageProps<"/[locale]">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  return publicPageMetadata(locale, "home");
}

/** The artist as schema.org data. Left out if the settings cannot be read. */
async function ArtistStructuredData({ locale }: { locale: Locale }) {
  await connection();
  let config;
  try {
    config = await loadSiteConfig();
  } catch {
    return null;
  }
  const t = await getTranslations({ locale, namespace: "Seo" });
  const area = serviceAreaFor(config.settings.serviceArea, locale, t("areaPlaceholder"));
  const data = artistJsonLd({
    base: siteBaseUrl(),
    locale,
    name: t("siteName"),
    description: t("home.description", { area }),
    areaServed: area,
    socialLinks: config.settings.socialLinks,
  });
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />;
}

const sectionLabel = "text-xs font-semibold uppercase tracking-[0.2em] text-accent";

async function NowBookingLabel({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Home" });
  let zone = "Europe/Skopje";
  try {
    zone = (await loadSiteConfig()).settings.timezone;
  } catch {
    // The year is the same in nearly every case; the label must not fail the page.
  }
  return <>{t("label", { year: DateTime.now().setZone(zone).year })}</>;
}

async function ActCards({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Home" });
  let acts;
  try {
    acts = (await loadSiteConfig()).acts.filter((a) => a.isActive);
  } catch (error) {
    console.error(`home page: acts unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return <p className="mt-8 text-text-secondary">{t("actsLoadError")}</p>;
  }
  return (
    <ul className="mt-8 grid gap-6 md:grid-cols-2">
      {acts.map((act) => {
        const name = locale === "mk" ? act.nameMk : act.nameEn;
        const description = (locale === "mk" ? act.descriptionMk : act.descriptionEn).trim();
        const placeholder = t(act.id === "dj" || act.id === "piano" ? `actDescription.${act.id}` : "actDescription.other");
        return (
          <li key={act.id} className="flex flex-col rounded-card border border-divider bg-surface p-6">
            <ActIcon actId={act.id} />
            <h3 className="mt-4 font-display text-2xl">{name}</h3>
            <p className="mt-3 flex-1 whitespace-pre-line text-text-secondary">{description || placeholder}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              {isActPageId(act.id) && (
                <Link
                  href={`/${act.id}`}
                  className="inline-flex min-h-12 items-center rounded-button border border-accent px-5 font-semibold text-text hover:bg-accent hover:text-bg"
                >
                  {t("moreAboutAct", { act: name })}
                </Link>
              )}
              <Link
                href={{ pathname: "/book", query: { acts: act.id } }}
                className="inline-flex min-h-12 items-center rounded-button border border-divider px-5 text-text hover:border-muted"
              >
                {t("bookAct", { act: name })}
              </Link>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The first published gallery items. Nothing at all while there are none (or they cannot be read). */
async function GalleryExcerpt({ locale }: { locale: Locale }) {
  await connection();
  let data;
  try {
    data = await publicGallery(locale, { limit: HOME_GALLERY });
  } catch (error) {
    console.error(`home page: gallery unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return null;
  }
  if (data.items.length === 0) return null;
  const t = await getTranslations({ locale, namespace: "Home" });
  return (
    <section id="gallery" className="scroll-mt-6 py-12" aria-labelledby="gallery-heading" data-testid="home-gallery">
      <p className={sectionLabel}>{t("galleryLabel")}</p>
      <h2 id="gallery-heading" className="mt-3 font-display text-3xl sm:text-4xl">
        {t("galleryHeading")}
      </h2>
      <GalleryView items={data.items} actNames={data.actNames} />
      <Link href="/gallery" className="mt-8 inline-flex min-h-12 items-center rounded-button border border-accent px-5 font-semibold text-text hover:bg-accent hover:text-bg">
        {t("allGallery")}
      </Link>
    </section>
  );
}

/** The newest approved reviews. Nothing at all while there are none (or they cannot be read). */
async function LatestReviews({ locale }: { locale: Locale }) {
  await connection();
  let data;
  let config;
  try {
    [data, config] = await Promise.all([loadPublishedReviews(), loadSiteConfig()]);
  } catch (error) {
    console.error(`home page: reviews unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return null;
  }
  if (data.reviews.length === 0) return null;
  const t = await getTranslations({ locale, namespace: "Home" });
  const r = await getTranslations({ locale, namespace: "Reviews" });
  const c = await getTranslations({ locale, namespace: "Calendar" });
  const average = (data.stats.average ?? 0).toFixed(1).replace(".", c("decimalSeparator"));
  const ctx = { zone: config.settings.timezone, acts: config.acts };
  return (
    <section id="reviews" className="scroll-mt-6 py-12" aria-labelledby="reviews-heading" data-testid="home-reviews">
      <p className={sectionLabel}>{t("reviewsLabel")}</p>
      <h2 id="reviews-heading" className="mt-3 font-display text-3xl sm:text-4xl">
        {t("reviewsHeading")}
      </h2>
      <p className="mt-3 flex flex-wrap items-center gap-2 text-text-secondary">
        <Stars rating={data.stats.average ?? 0} label={null} />
        <span>
          {r("average", { average })} · {r("count", { count: data.stats.count })}
        </span>
      </p>
      <ul className="mt-8 grid gap-6 md:grid-cols-3">
        {data.reviews.slice(0, HOME_REVIEWS).map((review) => (
          <li key={review.id}>
            <ReviewCard review={review} locale={locale} ctx={ctx} />
          </li>
        ))}
      </ul>
      <Link href="/reviews" className="mt-8 inline-flex min-h-12 items-center rounded-button border border-accent px-5 font-semibold text-text hover:bg-accent hover:text-bg">
        {t("allReviews")}
      </Link>
    </section>
  );
}

export default async function HomePage({ params }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("Home");

  return (
    <>
      <SiteHeader locale={locale} path="/" />

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4">
        <section className="grid items-center gap-10 py-12 sm:py-20 lg:grid-cols-[1.1fr_1fr]" aria-labelledby="hero-heading">
          <div>
            <p className={sectionLabel}>
              <Suspense fallback={t("labelNoYear")}>
                <NowBookingLabel locale={locale} />
              </Suspense>
            </p>
            <h1 id="hero-heading" className="mt-4 font-display text-4xl leading-tight sm:text-6xl">
              {t("headline")}
            </h1>
            <p className="mt-6 max-w-xl text-lg text-text-secondary">{t("intro")}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/book" className="inline-flex min-h-12 items-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110">
                {t("checkAvailability")}
              </Link>
              <a href="#acts" className="inline-flex min-h-12 items-center rounded-button border border-divider px-6 text-text hover:border-muted">
                {t("hearTheActs")}
              </a>
            </div>
          </div>
          {/* Media area for the hero video. Until the artist provides one it shows its placeholder. */}
          <figure className="flex aspect-video items-center justify-center rounded-card border border-divider bg-surface p-6 text-center">
            <figcaption className="text-muted">
              <span className="sr-only">{t("heroMediaLabel")}: </span>
              {t("heroMedia")}
            </figcaption>
          </figure>
        </section>

        <section id="acts" className="scroll-mt-6 py-12" aria-labelledby="acts-heading">
          <p className={sectionLabel}>{t("actsLabel")}</p>
          <h2 id="acts-heading" className="mt-3 font-display text-3xl sm:text-4xl">
            {t("actsHeading")}
          </h2>
          <p className="mt-3 max-w-2xl text-text-secondary">{t("actsIntro")}</p>
          <Suspense fallback={<div className="mt-8 h-64 rounded-card border border-divider bg-surface" aria-hidden="true" />}>
            <ActCards locale={locale} />
          </Suspense>
        </section>

        <Suspense fallback={null}>
          <GalleryExcerpt locale={locale} />
        </Suspense>

        <Suspense fallback={null}>
          <LatestReviews locale={locale} />
        </Suspense>

        <Suspense fallback={null}>
          <ArtistStructuredData locale={locale} />
        </Suspense>
      </main>

      <SiteFooter locale={locale} />
    </>
  );
}
