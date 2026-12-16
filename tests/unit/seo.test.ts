// Search visibility (plan section 22, milestone 12) without a server: every
// address is built from APP_URL, the sitemap lists the public pages in both
// languages and no private route, robots.txt disallows the private routes,
// private pages are noindex, structured data has the required fields and no
// rating or review markup, and every public page has its own title and
// description in each language (section 16, feature tests).
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import mk from "@/messages/mk.json";
import {
  ACT_PAGE_IDS,
  artistJsonLd,
  jsonLdText,
  languageAlternates,
  pageMetadata,
  PRIVATE_PREFIXES,
  PUBLIC_PATHS,
  robotsRules,
  serviceAreaFor,
  SHARE_IMAGE,
  siteBaseUrl,
  sitemapEntries,
  type SeoLocale,
  unknownActPath,
} from "@/lib/seo";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const LIVE = "https://www.example.mk";

describe("APP_URL", () => {
  it("is the base of every address, without a trailing slash", () => {
    expect(siteBaseUrl("https://www.example.mk/")).toBe(LIVE);
    expect(siteBaseUrl("  https://www.example.mk//  ")).toBe(LIVE);
    expect(siteBaseUrl(undefined)).toBe("http://localhost:3000");
    expect(siteBaseUrl("")).toBe("http://localhost:3000");
  });

  it("switches canonical links, alternates, share tags, the sitemap and robots.txt to the real domain", () => {
    for (const base of ["http://localhost:3000", LIVE]) {
      const meta = pageMetadata({ base, locale: "en", path: "/piano", title: "T", description: "D", siteName: "S", imageAlt: "A" });
      expect(meta.alternates?.canonical).toBe(`${base}/en/piano`);
      expect(meta.alternates?.languages).toEqual({ mk: `${base}/mk/piano`, en: `${base}/en/piano`, "x-default": `${base}/mk/piano` });
      expect(meta.metadataBase?.toString()).toBe(`${base}/`);
      const og = meta.openGraph as { url: string; images: { url: string; width: number; height: number }[] };
      expect(og.url).toBe(`${base}/en/piano`);
      expect(og.images).toEqual([expect.objectContaining({ url: `${base}/share/default.png`, width: 1200, height: 630 })]);
      expect((meta.twitter as { images: { url: string }[] }).images[0].url).toBe(`${base}/share/default.png`);

      const urls = sitemapEntries(base, ["piano"]).flatMap((e) => [e.url, ...Object.values(e.alternates?.languages ?? {})]).map(String);
      expect(urls.every((u) => u.startsWith(`${base}/`))).toBe(true);
      expect(robotsRules(base).sitemap).toBe(`${base}/sitemap.xml`);
      expect(artistJsonLd({ base, locale: "mk", name: "N", description: "D", areaServed: "Скопје", socialLinks: {} }).url).toBe(`${base}/mk`);
    }
  });
});

describe("page metadata", () => {
  const input = { base: LIVE, locale: "mk" as const, path: "/", title: "Наслов", description: "Опис", siteName: "Име", imageAlt: "Слика" };

  it("public pages: indexable, canonical, hreflang mk/en/x-default, Open Graph and Twitter card", () => {
    const meta = pageMetadata(input);
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.alternates?.canonical).toBe(`${LIVE}/mk`);
    expect(meta.alternates?.languages).toEqual({ mk: `${LIVE}/mk`, en: `${LIVE}/en`, "x-default": `${LIVE}/mk` });
    expect(meta.openGraph).toMatchObject({ type: "website", siteName: "Име", title: "Наслов", description: "Опис", locale: "mk_MK", alternateLocale: ["en_US"] });
    expect(meta.twitter).toMatchObject({ card: "summary_large_image", title: "Наслов", description: "Опис" });
  });

  it("private pages (status, review link): noindex, and no canonical, alternates or share tags", () => {
    const meta = pageMetadata({ ...input, noindex: true });
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.alternates).toBeUndefined();
    expect(meta.openGraph).toBeUndefined();
    expect(meta.twitter).toBeUndefined();
  });

  it("hreflang alternates are the same set for both language versions of a page", () => {
    expect(languageAlternates(LIVE, "/book")).toEqual({ mk: `${LIVE}/mk/book`, en: `${LIVE}/en/book`, "x-default": `${LIVE}/mk/book` });
  });
});

describe("sitemap.xml", () => {
  const entries = sitemapEntries(LIVE, ["piano"]);
  const urls = entries.map((e) => e.url);

  it("lists every public page in both languages, the piano page included", () => {
    const expected = [...PUBLIC_PATHS, "/piano"].flatMap((p) => ["mk", "en"].map((l) => `${LIVE}/${l}${p === "/" ? "" : p}`));
    expect([...urls].sort()).toEqual([...expected].sort());
    expect(urls).toHaveLength(12);
    expect(new Set(urls).size).toBe(urls.length);
    for (const e of entries) expect(Object.keys(e.alternates?.languages ?? {})).toEqual(["mk", "en", "x-default"]);
  });

  it("lists no private route: booking status, review links, admin, API", () => {
    for (const u of urls) {
      const path = new URL(u).pathname;
      for (const prefix of PRIVATE_PREFIXES) expect(path.startsWith(prefix), `${u} under ${prefix}`).toBe(false);
      expect(path).not.toMatch(/\/(booking|review|admin|api)(\/|$)/);
    }
  });

  it("leaves out an act that is switched off, and ids that have no page (the removed act included)", () => {
    // Even if the database still listed the removed act as active, it has no page.
    const only = sitemapEntries(LIVE, ["piano", "saxophone", "dj"]).map((e) => e.url);
    expect(only).toContain(`${LIVE}/en/piano`);
    expect(only.some((u) => u.endsWith("/dj"))).toBe(false);
    expect(only.some((u) => u.endsWith("/saxophone"))).toBe(false);
    expect(ACT_PAGE_IDS).toEqual(["piano"]);
  });
});

describe("robots.txt", () => {
  it("allows the site and disallows admin, the API, booking status and review-link pages in both languages", () => {
    const robots = robotsRules(LIVE);
    expect(robots.rules).toEqual({
      userAgent: "*",
      allow: "/",
      disallow: ["/admin", "/api", "/mk/booking/", "/mk/review/", "/en/booking/", "/en/review/"],
    });
  });

  it("does not block the public reviews page (/review/ with a slash is not /reviews)", () => {
    const disallow = robotsRules(LIVE).rules as { disallow: string[] };
    for (const l of ["mk", "en"]) expect(disallow.disallow.some((d) => `/${l}/reviews`.startsWith(d))).toBe(false);
  });
});

describe("structured data", () => {
  const data = artistJsonLd({
    base: LIVE,
    locale: "en",
    name: "Ana Petrovska",
    description: "Pianist.",
    areaServed: "Skopje",
    socialLinks: { Instagram: "https://instagram.com/ana", Old: "http://example.com/x", Broken: "not a url" },
  });

  it("describes the artist as a schema.org MusicGroup with name, URL, area served and sameAs", () => {
    expect(data).toEqual({
      "@context": "https://schema.org",
      "@type": "MusicGroup",
      "@id": `${LIVE}/#artist`,
      name: "Ana Petrovska",
      url: `${LIVE}/en`,
      description: "Pianist.",
      image: `${LIVE}${SHARE_IMAGE.path}`,
      areaServed: { "@type": "Place", name: "Skopje" },
      sameAs: ["https://instagram.com/ana"],
    });
  });

  it("has no rating or review markup, and no sameAs while there are no social links", () => {
    const text = JSON.stringify(data);
    for (const key of ["aggregateRating", "review", "Review", "ratingValue"]) expect(text).not.toContain(key);
    expect(artistJsonLd({ base: LIVE, locale: "mk", name: "N", description: "D", areaServed: "A", socialLinks: {} })).not.toHaveProperty("sameAs");
  });

  it("cannot close its script tag", () => {
    const text = jsonLdText({ name: "</script><script>alert(1)</script> & co" });
    expect(text).not.toContain("<");
    expect(text).not.toContain(">");
    expect(JSON.parse(text)).toEqual({ name: "</script><script>alert(1)</script> & co" });
  });
});

describe("service area", () => {
  it("uses the setting in both languages, or the Macedonian and English forms around a slash", () => {
    expect(serviceAreaFor("Skopje", "mk", "[P]")).toBe("Skopje");
    expect(serviceAreaFor("Скопје / Skopje", "mk", "[P]")).toBe("Скопје");
    expect(serviceAreaFor("Скопје / Skopje", "en", "[P]")).toBe("Skopje");
    expect(serviceAreaFor("Скопје/Skopje", "en", "[P]")).toBe("Skopje");
  });

  it("shows the bracketed placeholder while the setting is empty", () => {
    expect(serviceAreaFor("", "en", "[SERVICE AREA]")).toBe("[SERVICE AREA]");
    expect(serviceAreaFor("   ", "mk", "[ГРАД ИЛИ РЕГИОН]")).toBe("[ГРАД ИЛИ РЕГИОН]");
    expect(serviceAreaFor(" / Skopje", "mk", "[P]")).toBe("[P]");
  });
});

describe("titles and descriptions in the message files", () => {
  const MESSAGES = { mk, en } as const;
  const PUBLIC = ["home", "book", "gallery", "reviews", "privacy", "act.piano"] as const;
  const PRIVATE = ["status", "review"] as const;
  const sample = { mk: { area: "Скопје", act: "Саксофон" }, en: { area: "Skopje", act: "Saxophone" } };
  const artist = { mk: "[ИМЕ НА УМЕТНИКОТ]", en: "[ARTIST NAME]" };
  const realName = { mk: "Ана Петровска", en: "Ana Petrovska" };

  function texts(locale: SeoLocale, area = sample[locale].area) {
    // Keys are built from the page names, so the translator is used untyped here.
    const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "Seo" }) as unknown as (key: string, values?: Record<string, string>) => string;
    const values = { area, act: sample[locale].act };
    return Object.fromEntries([...PUBLIC, ...PRIVATE, "act.other"].map((k) => [k, { title: t(`${k}.title`, values), description: t(`${k}.description`, values) }]));
  }

  for (const locale of ["mk", "en"] as const) {
    it(`${locale}: every public page has its own title and description`, () => {
      const all = texts(locale);
      const titles = [...PUBLIC, ...PRIVATE].map((k) => all[k].title);
      const descriptions = [...PUBLIC, ...PRIVATE].map((k) => all[k].description);
      expect(new Set(titles).size).toBe(titles.length);
      expect(new Set(descriptions).size).toBe(descriptions.length);
      for (const k of PUBLIC) {
        expect(all[k].title, k).toContain(artist[locale]);
        expect(all[k].title.trim().length, k).toBeGreaterThan(20);
        expect(all[k].description.trim().length, k).toBeGreaterThan(60);
      }
    });

    it(`${locale}: about 60 characters per title and 155 per description, with a real name and area`, () => {
      for (const [k, v] of Object.entries(texts(locale))) {
        const title = v.title.replaceAll(artist[locale], realName[locale]);
        const description = v.description.replaceAll(artist[locale], realName[locale]);
        expect(title.length, `${k}: ${title}`).toBeLessThanOrEqual(65);
        expect(description.length, `${k}: ${description}`).toBeLessThanOrEqual(165);
      }
    });

    it(`${locale}: the service area from settings is used, and the bracketed placeholder while it is empty`, () => {
      const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "Seo" });
      const placeholder = t("areaPlaceholder");
      expect(placeholder).toMatch(/^\[.+\]$/);
      const withArea = texts(locale);
      const empty = texts(locale, serviceAreaFor("", locale, placeholder));
      for (const k of ["home", "book", "act.piano"]) {
        expect(withArea[k].title, k).toContain(sample[locale].area);
        expect(empty[k].title, k).toContain(placeholder);
      }
    });
  }

  it("the two languages differ for every page", () => {
    const m = texts("mk");
    const e = texts("en");
    for (const k of [...PUBLIC, ...PRIVATE]) {
      expect(m[k].title, k).not.toBe(e[k].title);
      expect(m[k].description, k).not.toBe(e[k].description);
    }
  });
});

describe("unknown act addresses (answered 404 by the proxy, before anything renders)", () => {
  it("sends an address only the act page could match, for an act with no page, to a route-level 404", () => {
    for (const path of ["/en/dj", "/mk/dj", "/en/saxophone", "/en/dj/", "/mk/booking", "/en/review", "/en/no-such-act-123"]) {
      const target = unknownActPath(path);
      expect(target, path).not.toBeNull();
      // Two segments below the locale that no route matches, so Next.js answers 404 itself.
      expect(target!, path).toMatch(/^\/(mk|en)\/[^/]+\/[^/]+$/);
      expect(target!.startsWith(path.slice(0, 4)), path).toBe(true);
    }
  });

  it("leaves real pages, the act pages, deeper addresses and unknown locales alone", () => {
    const untouched = [
      "/",
      "/en",
      "/mk/",
      ...SEO_LOCALES_FOR_TEST.flatMap((l) => [...PUBLIC_PATHS.filter((p) => p !== "/"), ...ACT_PAGE_IDS.map((id) => `/${id}`)].map((p) => `/${l}${p}`)),
      "/en/booking/K7M2Q9XWTA",
      "/mk/booking/K7M2Q9XWTA/manage",
      "/en/review/abc",
      "/fr/dj",
      "/admin",
      "/admin/gigs",
    ];
    for (const path of untouched) expect(unknownActPath(path), path).toBeNull();
  });

  it("knows every page folder under app/[locale] (a new page must be added to PUBLIC_PATHS or the act ids)", () => {
    const dir = join(process.cwd(), "app", "[locale]");
    const pages = readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("[") && existsSync(join(dir, d.name, "page.tsx")))
      .map((d) => d.name);
    expect(pages.length).toBeGreaterThan(0);
    for (const name of pages) expect(unknownActPath(`/en/${name}`), name).toBeNull();
  });
});

const SEO_LOCALES_FOR_TEST: readonly SeoLocale[] = ["mk", "en"];
