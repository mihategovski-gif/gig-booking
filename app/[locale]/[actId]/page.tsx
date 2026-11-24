// Act page (plan sections 9.1 and 22): /mk/dj, /mk/piano, /en/dj, /en/piano.
// Heading, the act's description from admin Settings, a button to the booking
// page with the act chosen, the published gallery items marked with the act,
// and approved reviews of gigs that included it.
//
// Only the plan's acts have a page: any other address is a real 404 (checked
// before anything is sent). An act switched off in admin shows "not found"
// with noindex, and is left out of the sitemap and the home page.
import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { GalleryView } from "@/components/site/gallery-view";
import { ActIcon } from "@/components/site/icons";
import { ReviewCard } from "@/components/site/review-card";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Link } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { publicGallery } from "@/lib/gallery-data";
import { loadPublishedReviews } from "@/lib/reviews-data";
import { ACT_PAGE_IDS, isActPageId } from "@/lib/seo";
import { actPageMetadata } from "@/lib/seo-metadata";
import { loadSiteConfig } from "@/lib/site-data";

/** Reviews shown on an act page, newest first; the rest are on the reviews page. */
const ACT_REVIEWS = 6;

const sectionLabel = "text-xs font-semibold uppercase tracking-[0.2em] text-accent";
const outlineButton =
  "inline-flex min-h-12 items-center rounded-button border border-accent px-5 font-semibold text-text hover:bg-accent hover:text-bg";

/**
 * The act id is read before anything is sent, so an unknown address gets a
 * real 404 status. That makes the page wait for its params on navigation,
 * which Next.js asks to be declared.
 */
export const instant = false;

export function generateStaticParams() {
  return ACT_PAGE_IDS.map((actId) => ({ actId }));
}

export async function generateMetadata({ params }: PageProps<"/[locale]/[actId]">): Promise<Metadata> {
  const { locale, actId } = await params;
  if (!hasLocale(routing.locales, locale) || !isActPageId(actId)) return {};
  return actPageMetadata(locale, actId);
}

/** Gallery items marked with this act. Nothing while there are none (or they cannot be read). */
async function ActGallery({ locale, actId }: { locale: Locale; actId: string }) {
  let data;
  try {
    data = await publicGallery(locale, { actId });
  } catch (error) {
    console.error(`act page: gallery unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return null;
  }
  if (data.items.length === 0) return null;
  const t = await getTranslations({ locale, namespace: "Act" });
  return (
    <section className="py-12" aria-labelledby="act-gallery-heading" data-testid="act-gallery">
      <h2 id="act-gallery-heading" className="font-display text-3xl sm:text-4xl">
        {t("galleryHeading")}
      </h2>
      <GalleryView items={data.items} actNames={data.actNames} />
      <Link href="/gallery" className={`mt-8 ${outlineButton}`}>
        {t("allGallery")}
      </Link>
    </section>
  );
}

/** Approved reviews of gigs that included this act. Nothing while there are none. */
async function ActReviews({ locale, actId, ctx }: { locale: Locale; actId: string; ctx: Parameters<typeof ReviewCard>[0]["ctx"] }) {
  let reviews;
  try {
    reviews = (await loadPublishedReviews()).reviews.filter((r) => r.actIds.includes(actId));
  } catch (error) {
    console.error(`act page: reviews unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return null;
  }
  if (reviews.length === 0) return null;
  const t = await getTranslations({ locale, namespace: "Act" });
  return (
    <section className="py-12" aria-labelledby="act-reviews-heading" data-testid="act-reviews">
      <h2 id="act-reviews-heading" className="font-display text-3xl sm:text-4xl">
        {t("reviewsHeading")}
      </h2>
      <ul className="mt-8 grid gap-6 md:grid-cols-3">
        {reviews.slice(0, ACT_REVIEWS).map((review) => (
          <li key={review.id}>
            <ReviewCard review={review} locale={locale} ctx={ctx} />
          </li>
        ))}
      </ul>
      <Link href="/reviews" className={`mt-8 ${outlineButton}`}>
        {t("allReviews")}
      </Link>
    </section>
  );
}

async function ActContent({ locale, actId }: { locale: Locale; actId: string }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Act" });
  const h = await getTranslations({ locale, namespace: "Home" });
  let config;
  try {
    config = await loadSiteConfig();
  } catch (error) {
    console.error(`act page: settings unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return (
      <p role="alert" className="py-12 text-text-secondary">
        {t("loadError")}
      </p>
    );
  }
  const act = config.acts.find((a) => a.id === actId);
  if (!act || !act.isActive) notFound();

  const name = locale === "mk" ? act.nameMk : act.nameEn;
  const description = (locale === "mk" ? act.descriptionMk : act.descriptionEn).trim();
  const ctx = { zone: config.settings.timezone, acts: config.acts };

  return (
    <>
      <section className="grid gap-8 py-12 sm:py-16 lg:grid-cols-[1.2fr_1fr]" aria-labelledby="act-heading">
        <div>
          <p className={sectionLabel}>{t("label")}</p>
          <div className="mt-4 flex items-center gap-4">
            <ActIcon actId={act.id} className="h-12 w-12 shrink-0" />
            <h1 id="act-heading" className="font-display text-4xl leading-tight sm:text-6xl">
              {name}
            </h1>
          </div>
          <p className="mt-6 max-w-2xl whitespace-pre-line text-lg text-text-secondary">{description || h(`actDescription.${actId}`)}</p>
        </div>
        <div className="self-start rounded-card border border-divider bg-surface p-6">
          <h2 className="font-display text-2xl">{t("bookHeading", { act: name })}</h2>
          <p className="mt-3 text-text-secondary">{t("bookIntro")}</p>
          <Link
            href={{ pathname: "/book", query: { acts: act.id } }}
            className="mt-6 inline-flex min-h-12 items-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110"
          >
            {h("bookAct", { act: name })}
          </Link>
        </div>
      </section>
      <ActGallery locale={locale} actId={act.id} />
      <ActReviews locale={locale} actId={act.id} ctx={ctx} />
    </>
  );
}

export default async function ActPage({ params }: PageProps<"/[locale]/[actId]">) {
  const { locale, actId } = await params;
  if (!hasLocale(routing.locales, locale) || !isActPageId(actId)) notFound();
  setRequestLocale(locale);

  return (
    <>
      <SiteHeader locale={locale} path={`/${actId}`} />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4">
        <Suspense fallback={<div className="my-12 h-64 rounded-card border border-divider bg-surface" aria-hidden="true" />}>
          <ActContent locale={locale} actId={actId} />
        </Suspense>
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}
