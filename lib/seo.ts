// Search visibility (plan section 22): page addresses, metadata, sitemap,
// robots rules and structured data. Pure functions with no I/O, so the same
// code is unit-tested with any base address. Every absolute address is built
// from APP_URL (`siteBaseUrl()`), so canonical links, sitemap entries and the
// share image switch to the real domain when APP_URL does.

import type { Metadata, MetadataRoute } from "next";

export type SeoLocale = "mk" | "en";
export const SEO_LOCALES: readonly SeoLocale[] = ["mk", "en"];
/** "/" redirects to Macedonian, so x-default points at the Macedonian page. */
export const DEFAULT_LOCALE: SeoLocale = "mk";

/**
 * The act the plan offers (piano only). The act page exists for this id;
 * any other address under /[locale]/ is a real 404. An act switched off in
 * admin has no page and is left out of the sitemap.
 */
export const ACT_PAGE_IDS = ["piano"] as const;
export const isActPageId = (id: string): id is (typeof ACT_PAGE_IDS)[number] => (ACT_PAGE_IDS as readonly string[]).includes(id);

/** Public pages without the locale. The act page (`/piano`) is added while the act is active. */
export const PUBLIC_PATHS = ["/", "/book", "/gallery", "/reviews", "/privacy"] as const;

/**
 * `/mk/<x>` or `/en/<x>` that only the act page's `[actId]` route could match,
 * where `<x>` is neither a page nor an act with a page: the address the proxy
 * rewrites it to, which no route matches, so Next.js answers a real 404 before
 * anything renders. Otherwise, with Partial Prefetching, the first request for
 * such an address gets the act page's streamed shell with status 200 (the 404
 * is only cached for later requests). Null for every other address.
 */
export function unknownActPath(pathname: string): string | null {
  const m = pathname.match(/^\/([^/]+)\/([^/]+)\/?$/);
  if (!m) return null;
  const [, locale, segment] = m;
  if (!(SEO_LOCALES as readonly string[]).includes(locale)) return null;
  if ((PUBLIC_PATHS as readonly string[]).includes(`/${segment}`) || isActPageId(segment)) return null;
  return `/${locale}/not-found/404`;
}

/**
 * Private pages and routes: never in the sitemap, disallowed in robots.txt,
 * and `noindex` (meta tag on pages, X-Robots-Tag header on everything).
 */
export const PRIVATE_PREFIXES = ["/admin", "/api", ...SEO_LOCALES.flatMap((l) => [`/${l}/booking/`, `/${l}/review/`])];

/** The default share image (1200 x 630) in `public/`, replaceable by the artist. */
export const SHARE_IMAGE = { path: "/share/default.png", width: 1200, height: 630, type: "image/png" } as const;

const OG_LOCALE: Record<SeoLocale, string> = { mk: "mk_MK", en: "en_US" };

/** APP_URL without a trailing slash; http://localhost:3000 when it is not set (as for emails). */
export function siteBaseUrl(appUrl: string | undefined = process.env.APP_URL): string {
  return (appUrl?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

/** Absolute address of a public page: `/` becomes `/mk`, `/book` becomes `/mk/book`. */
export function pageUrl(base: string, locale: SeoLocale, path: string): string {
  return `${base}/${locale}${path === "/" ? "" : path}`;
}

/** hreflang alternates for one page: mk, en and x-default (the Macedonian page). */
export function languageAlternates(base: string, path: string): Record<string, string> {
  return {
    mk: pageUrl(base, "mk", path),
    en: pageUrl(base, "en", path),
    "x-default": pageUrl(base, DEFAULT_LOCALE, path),
  };
}

/**
 * The service area as shown in one language. The setting is a single text;
 * "Скопје / Skopje" gives the Macedonian form before the slash and the English
 * one after it. Empty: the bracketed placeholder from the message files.
 */
export function serviceAreaFor(setting: string, locale: SeoLocale, placeholder: string): string {
  const parts = setting.split("/").map((p) => p.trim());
  const text = parts.length >= 2 ? (locale === "mk" ? parts[0] : parts.slice(1).join(" / ")) : setting.trim();
  return text || placeholder;
}

export interface PageMetaInput {
  base: string;
  locale: SeoLocale;
  /** The page without the locale, e.g. "/" or "/book". */
  path: string;
  title: string;
  description: string;
  siteName: string;
  imageAlt: string;
  /** Private pages: noindex, no canonical or alternates, no share tags. */
  noindex?: boolean;
}

/** Full metadata for one page. Built whole per page: Next.js replaces nested fields such as openGraph instead of merging them. */
export function pageMetadata(p: PageMetaInput): Metadata {
  if (p.noindex) {
    return { title: p.title, description: p.description, robots: { index: false, follow: false } };
  }
  const url = pageUrl(p.base, p.locale, p.path);
  const image = { url: `${p.base}${SHARE_IMAGE.path}`, width: SHARE_IMAGE.width, height: SHARE_IMAGE.height, type: SHARE_IMAGE.type, alt: p.imageAlt };
  return {
    metadataBase: new URL(`${p.base}/`),
    title: p.title,
    description: p.description,
    alternates: { canonical: url, languages: languageAlternates(p.base, p.path) },
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      url,
      siteName: p.siteName,
      title: p.title,
      description: p.description,
      locale: OG_LOCALE[p.locale],
      alternateLocale: SEO_LOCALES.filter((l) => l !== p.locale).map((l) => OG_LOCALE[l]),
      images: [image],
    },
    twitter: { card: "summary_large_image", title: p.title, description: p.description, images: [{ url: image.url, alt: p.imageAlt }] },
  };
}

/** sitemap.xml: every public page in both languages, each with its hreflang alternates. */
export function sitemapEntries(base: string, activeActIds: readonly string[]): MetadataRoute.Sitemap {
  const paths: string[] = [...PUBLIC_PATHS, ...activeActIds.filter(isActPageId).map((id) => `/${id}`)];
  return paths.flatMap((path) =>
    SEO_LOCALES.map((locale) => ({
      url: pageUrl(base, locale, path),
      changeFrequency: path === "/privacy" ? ("yearly" as const) : ("weekly" as const),
      priority: path === "/" ? 1 : path === "/privacy" ? 0.2 : 0.8,
      alternates: { languages: languageAlternates(base, path) },
    })),
  );
}

/** robots.txt: public pages allowed; admin, API, booking status and review-link pages disallowed. */
export function robotsRules(base: string): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: PRIVATE_PREFIXES },
    sitemap: `${base}/sitemap.xml`,
  };
}

/** Only https addresses (the footer shows the same set). */
export function httpsLinks(links: Record<string, string>): string[] {
  return Object.values(links).filter((url) => {
    try {
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  });
}

export interface ArtistJsonLdInput {
  base: string;
  locale: SeoLocale;
  name: string;
  description: string;
  areaServed: string;
  socialLinks: Record<string, string>;
}

/**
 * Home page structured data (section 22): the artist as a MusicGroup (a
 * performer that may be one person, and the schema.org type that has
 * `areaServed`). No rating or review markup.
 */
export function artistJsonLd(p: ArtistJsonLdInput): Record<string, unknown> {
  const sameAs = httpsLinks(p.socialLinks);
  return {
    "@context": "https://schema.org",
    "@type": "MusicGroup",
    "@id": `${p.base}/#artist`,
    name: p.name,
    url: pageUrl(p.base, p.locale, "/"),
    description: p.description,
    image: `${p.base}${SHARE_IMAGE.path}`,
    areaServed: { "@type": "Place", name: p.areaServed },
    ...(sameAs.length > 0 ? { sameAs } : {}),
  };
}

/** JSON for a <script type="application/ld+json">, safe inside HTML ("<" can never close the script). */
export function jsonLdText(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}
