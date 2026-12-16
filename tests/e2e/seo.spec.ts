// Milestone 12, "done when": unique titles and descriptions in both
// languages; sitemap and robots are served; private pages are noindex;
// structured data validates. Plus the piano page, canonical and hreflang
// links, share tags and the share image. Everything is read from the running
// site; nothing is written. Addresses are expected to start with APP_URL.
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { siteBaseUrl } from "../../lib/seo";
import { adminDb } from "../../scripts/bookings/booking-tools";
import { DEPLOYED } from "./helpers";

const BASE = DEPLOYED ? siteBaseUrl(process.env.E2E_BASE_URL) : siteBaseUrl(process.env.APP_URL);
const LOCALES = ["mk", "en"] as const;
const PUBLIC = ["/", "/book", "/gallery", "/reviews", "/privacy", "/piano"];
const pageUrl = (locale: string, path: string) => `/${locale}${path === "/" ? "" : path}`;

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Reads the same pages at any width: desktop only");
});

async function activeActs(): Promise<{ id: string; name_mk: string; name_en: string }[]> {
  const { data, error } = await adminDb().from("acts").select("id, name_mk, name_en, is_active").order("sort_order");
  if (error) throw new Error(`Could not read acts: ${error.message}`);
  return (data ?? []).filter((a) => a.is_active);
}

test("every public page in both languages has its own title and description, canonical, hreflang, share tags and one h1", async ({ page }) => {
  const seen: { url: string; title: string; description: string }[] = [];
  for (const locale of LOCALES) {
    for (const path of PUBLIC) {
      const url = pageUrl(locale, path);
      const response = await page.goto(url);
      expect(response?.status(), url).toBe(200);
      expect(response?.headers()["x-robots-tag"] ?? "", url).not.toContain("noindex");
      await page.waitForLoadState("networkidle");
      await expect(page.locator('meta[name="description"]')).toHaveCount(1);

      const head = await page.evaluate(() => {
        const meta = (sel: string) => document.querySelector(sel)?.getAttribute("content") ?? null;
        const alternates = Object.fromEntries(
          [...document.querySelectorAll('link[rel="alternate"][hreflang]')].map((l) => [l.getAttribute("hreflang"), l.getAttribute("href")]),
        );
        return {
          lang: document.documentElement.lang,
          title: document.title,
          description: meta('meta[name="description"]'),
          robots: meta('meta[name="robots"]'),
          canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null,
          alternates,
          ogTitle: meta('meta[property="og:title"]'),
          ogDescription: meta('meta[property="og:description"]'),
          ogUrl: meta('meta[property="og:url"]'),
          ogImage: meta('meta[property="og:image"]'),
          ogImageWidth: meta('meta[property="og:image:width"]'),
          ogImageHeight: meta('meta[property="og:image:height"]'),
          ogLocale: meta('meta[property="og:locale"]'),
          twitterCard: meta('meta[name="twitter:card"]'),
          h1: document.querySelectorAll("h1").length,
        };
      });

      const canonical = `${BASE}${url}`;
      expect(head.lang, url).toBe(locale);
      expect(head.title.length, url).toBeGreaterThan(20);
      expect(head.description?.length ?? 0, url).toBeGreaterThan(60);
      expect(head.title, url).toContain(locale === "mk" ? "[ИМЕ НА УМЕТНИКОТ]" : "[ARTIST NAME]");
      expect(head.robots ?? "index", url).not.toContain("noindex");
      expect(head.canonical, url).toBe(canonical);
      expect(head.alternates, url).toEqual({ mk: `${BASE}${pageUrl("mk", path)}`, en: `${BASE}${pageUrl("en", path)}`, "x-default": `${BASE}${pageUrl("mk", path)}` });
      expect([head.ogTitle, head.ogDescription, head.ogUrl], url).toEqual([head.title, head.description, canonical]);
      expect([head.ogImage, head.ogImageWidth, head.ogImageHeight], url).toEqual([`${BASE}/share/default.png`, "1200", "630"]);
      expect(head.ogLocale, url).toBe(locale === "mk" ? "mk_MK" : "en_US");
      expect(head.twitterCard, url).toBe("summary_large_image");
      expect(head.h1, url).toBe(1);
      seen.push({ url, title: head.title, description: head.description! });
    }
  }
  const titles = seen.map((s) => s.title);
  const descriptions = seen.map((s) => s.description);
  expect(new Set(titles).size, "every title is different").toBe(titles.length);
  expect(new Set(descriptions).size, "every description is different").toBe(descriptions.length);
  for (const s of seen) console.log(`${s.url.padEnd(13)} ${s.title.length.toString().padStart(3)} | ${s.title}`);
  console.log(`${seen.length} pages: ${seen.length} different titles and ${seen.length} different descriptions; canonical, hreflang and share tags from ${BASE}`);
});

test("private pages are noindex: booking status, manage links, review links, admin and the API", async ({ page, request }) => {
  const manage = `/en/booking/K7M2Q9XWTA/manage?token=${"A".repeat(43)}`;
  const pages = [
    "/mk/booking/K7M2Q9XWTA",
    "/en/booking/K7M2Q9XWTA",
    manage,
    "/mk/review/not-a-real-review-link-0000000000000000000",
    "/en/review/not-a-real-review-link-0000000000000000000",
    "/admin/login",
    "/admin",
  ];
  for (const path of pages) {
    const response = await page.goto(path);
    expect(response?.headers()["x-robots-tag"], path).toBe("noindex, nofollow");
    await page.waitForLoadState("networkidle");
    await expect(page.locator('meta[name="robots"]'), path).toHaveAttribute("content", /noindex/);
    await expect(page.locator('link[rel="canonical"]'), path).toHaveCount(0);
    await expect(page.locator('meta[property="og:url"]'), path).toHaveCount(0);
  }
  // The manage page's address holds the change token: no Referer leaves it.
  await page.goto(manage);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(page.getByTestId("manage-invalid")).toBeVisible();

  const api = [
    "/api/reviews",
    "/api/bookings/K7M2Q9XWTA",
    `/api/bookings/K7M2Q9XWTA/manage?token=${"A".repeat(43)}`,
    "/api/availability?month=2027-06&hours=4&acts=piano",
    "/api/admin/bookings",
  ];
  for (const path of api) {
    const response = await request.get(path);
    expect(response.headers()["x-robots-tag"], path).toBe("noindex, nofollow");
  }
  console.log(`noindex (meta tag and X-Robots-Tag header): ${pages.join(", ")}; X-Robots-Tag on ${api.join(", ")}`);
});

test("sitemap.xml lists the public pages in both languages and no private route", async ({ request }) => {
  const response = await request.get("/sitemap.xml");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("xml");
  const xml = await response.text();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const acts = (await activeActs()).map((a) => `/${a.id}`);
  const expected = [...PUBLIC.filter((p) => p !== "/piano"), ...acts].flatMap((p) => LOCALES.map((l) => `${BASE}${pageUrl(l, p)}`));
  expect([...locs].sort()).toEqual([...expected].sort());
  for (const loc of locs) {
    expect(loc.startsWith(`${BASE}/`)).toBe(true);
    expect(new URL(loc).pathname).not.toMatch(/^\/(admin|api)|\/(booking|review)\//);
  }
  expect([...xml.matchAll(/hreflang="x-default"/g)]).toHaveLength(locs.length);
  console.log(`sitemap.xml: ${locs.length} addresses (${expected.length / 2} pages x 2 languages), each with mk, en and x-default alternates; none private`);
});

test("robots.txt allows the site, disallows the private routes and names the sitemap", async ({ request }) => {
  const response = await request.get("/robots.txt");
  expect(response.status()).toBe(200);
  const text = await response.text();
  const lines = text.split("\n").map((l) => l.trim());
  expect(lines).toContain("User-Agent: *");
  expect(lines).toContain("Allow: /");
  for (const d of ["/admin", "/api", "/mk/booking/", "/en/booking/", "/mk/review/", "/en/review/"]) expect(lines).toContain(`Disallow: ${d}`);
  expect(lines).toContain(`Sitemap: ${BASE}/sitemap.xml`);
  console.log(text.trim());
});

test("structured data on the home page describes the artist, with no rating or review markup", async ({ page }) => {
  for (const locale of LOCALES) {
    await page.goto(`/${locale}`);
    const script = page.locator('script[type="application/ld+json"]');
    await expect(script).toHaveCount(1);
    const data = JSON.parse((await script.textContent())!);
    expect(data).toMatchObject({
      "@context": "https://schema.org",
      "@type": "MusicGroup",
      "@id": `${BASE}/#artist`,
      url: `${BASE}/${locale}`,
      image: `${BASE}/share/default.png`,
      areaServed: { "@type": "Place" },
    });
    expect(typeof data.name).toBe("string");
    expect(data.description).toBe(await page.locator('meta[name="description"]').getAttribute("content"));
    expect(typeof data.areaServed.name).toBe("string");
    for (const url of data.sameAs ?? []) expect(url).toMatch(/^https:\/\//);
    const text = JSON.stringify(data);
    for (const key of ["aggregateRating", "review", "ratingValue"]) expect(text).not.toContain(key);
    console.log(`${locale}: ${text}`);
  }
});

test("the piano page: heading, booking button, linked from the home page and the top bar; other act addresses are 404", async ({ page, request }) => {
  // Piano only (scope change 2026-12-02): the one active act.
  expect((await activeActs()).map((a) => a.id)).toEqual(["piano"]);
  for (const act of await activeActs()) {
    for (const locale of LOCALES) {
      const name = locale === "mk" ? act.name_mk : act.name_en;
      await page.goto(`/${locale}/${act.id}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
      const book = page.getByRole("main").getByRole("link", { name: locale === "mk" ? `Резервирај ${name}` : `Book ${name}` });
      await expect(book).toHaveAttribute("href", `/${locale}/book`);
      const topBar = page.getByRole("navigation").getByRole("link", { name, exact: true });
      await expect(topBar).toHaveAttribute("href", `/${locale}/${act.id}`);
      await page.goto(`/${locale}`);
      const more = page.getByRole("link", { name: locale === "mk" ? `Повеќе за настапот: ${name}` : `More about the ${name} set` });
      await expect(more).toHaveAttribute("href", `/${locale}/${act.id}`);
    }
  }
  await page.goto("/en/piano");
  await page.getByRole("main").getByRole("link", { name: /^Book / }).click();
  await expect(page).toHaveURL(/\/en\/book$/);
  await expect(page.getByTestId("hours")).toBeVisible();

  // The removed act has no page in either language, and is not linked from the home page.
  // A never-visited address too: on a deployed site the first request for an unknown
  // act address used to get the page's streamed shell with status 200 (cached as 404 after).
  const fresh = `/en/no-such-act-${Date.now()}`;
  for (const path of [fresh, "/mk/dj", "/en/dj", "/en/saxophone", "/mk/booking", "/en/review", "/mk/admin"]) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
  for (const locale of LOCALES) {
    await page.goto(`/${locale}`);
    await expect(page.locator(`a[href$="/${locale}/dj"]`)).toHaveCount(0);
  }
  // An old shared link with the removed query parameter still opens the wizard, for piano.
  await page.goto("/en/book?acts=dj");
  await expect(page.getByTestId("hours")).toBeVisible();
  await expect(page.getByRole("button", { name: /^DJ/ })).toHaveCount(0);
  // The API refuses the removed act.
  expect((await request.get("/api/availability?month=2027-06&hours=4&acts=dj")).status()).toBe(400);
});

test("the default share image is served at 1200 x 630", async ({ request }) => {
  const response = await request.get("/share/default.png");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("image/png");
  const meta = await sharp(await response.body()).metadata();
  expect([meta.width, meta.height]).toEqual([1200, 630]);
});
