// Metadata of each public and private page (plan section 22), from the
// message files (`Seo`) and the service area in settings. The builders are in
// lib/seo.ts; this file only reads the texts and the settings.
import "server-only";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { pageMetadata, serviceAreaFor, siteBaseUrl, type SeoLocale } from "./seo";
import { loadSiteConfig } from "./site-data";

export type SeoPage = "home" | "book" | "gallery" | "reviews" | "privacy";
export type PrivatePage = "status" | "review";

const PATHS: Record<SeoPage, string> = { home: "/", book: "/book", gallery: "/gallery", reviews: "/reviews", privacy: "/privacy" };

/** Service area and act names from settings; placeholders when the database cannot be read (the page still gets its metadata). */
async function siteFacts(locale: SeoLocale, placeholder: string) {
  try {
    const config = await loadSiteConfig();
    return { area: serviceAreaFor(config.settings.serviceArea, locale, placeholder), acts: config.acts };
  } catch (error) {
    console.error(`page metadata: settings unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return { area: placeholder, acts: [] };
  }
}

export async function publicPageMetadata(locale: SeoLocale, page: SeoPage): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: "Seo" });
  const { area } = await siteFacts(locale, t("areaPlaceholder"));
  return pageMetadata({
    base: siteBaseUrl(),
    locale,
    path: PATHS[page],
    title: t(`${page}.title`, { area }),
    description: t(`${page}.description`, { area }),
    siteName: t("siteName"),
    imageAlt: t("imageAlt"),
  });
}

/** Act page metadata. DJ and piano have their own texts; any other act uses the general pattern with its name. */
export async function actPageMetadata(locale: SeoLocale, actId: string): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: "Seo" });
  const { area, acts } = await siteFacts(locale, t("areaPlaceholder"));
  const act = acts.find((a) => a.id === actId);
  const name = act ? (locale === "mk" ? act.nameMk : act.nameEn) : actId;
  const key = actId === "dj" || actId === "piano" ? actId : "other";
  return pageMetadata({
    base: siteBaseUrl(),
    locale,
    path: `/${actId}`,
    title: t(`act.${key}.title`, { area, act: name }),
    description: t(`act.${key}.description`, { area, act: name }),
    siteName: t("siteName"),
    imageAlt: t("imageAlt"),
  });
}

/** Booking status and review-link pages: their own title, and noindex. */
export async function privatePageMetadata(locale: SeoLocale, page: PrivatePage): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: "Seo" });
  return pageMetadata({
    base: siteBaseUrl(),
    locale,
    path: "",
    title: t(`${page}.title`),
    description: t(`${page}.description`),
    siteName: t("siteName"),
    imageAlt: t("imageAlt"),
    noindex: true,
  });
}
