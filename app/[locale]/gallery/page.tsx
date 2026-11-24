// Gallery page (plan sections 9.1 and 21): a responsive grid of the published
// photos and videos, ordered by sort_order and then newest first, with filter
// chips for the act and the type of event (only values that occur) and a
// lightbox. Read on each request, so a change in admin shows at once.
import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { GalleryView } from "@/components/site/gallery-view";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { routing, type Locale } from "@/i18n/routing";
import { publicGallery } from "@/lib/gallery-data";

export async function generateMetadata({ params }: PageProps<"/[locale]/gallery">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "Gallery" });
  return { title: t("metaTitle"), description: t("metaDescription") };
}

async function Items({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Gallery" });
  let data;
  try {
    data = await publicGallery(locale);
  } catch (error) {
    console.error(`gallery page: unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return (
      <p role="alert" className="mt-8 text-text-secondary">
        {t("loadError")}
      </p>
    );
  }
  if (data.items.length === 0) {
    return (
      <p className="mt-8 text-lg text-text-secondary" data-testid="gallery-empty">
        {t("none")}
      </p>
    );
  }
  return <GalleryView items={data.items} actNames={data.actNames} filters={data.filters} eagerFirstRow />;
}

export default async function GalleryPage({ params }: PageProps<"/[locale]/gallery">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("Gallery");

  return (
    <>
      <SiteHeader locale={locale} path="/gallery" />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pt-10 pb-16 sm:pt-14">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
        <h1 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">{t("heading")}</h1>
        <p className="mt-4 max-w-2xl text-lg text-text-secondary">{t("intro")}</p>
        <Suspense fallback={<div className="mt-8 h-64 rounded-card border border-divider bg-surface" aria-hidden="true" />}>
          <Items locale={locale} />
        </Suspense>
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}
