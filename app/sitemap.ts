// sitemap.xml (plan section 22): every public page in both languages, with
// hreflang alternates, built from APP_URL at request time. Act pages are
// listed for the acts that are switched on in admin. Private pages (booking
// status, review links, admin, API) are never listed.
import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { sitemapEntries, siteBaseUrl } from "@/lib/seo";
import { loadSiteConfig } from "@/lib/site-data";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  let activeActIds: string[];
  try {
    activeActIds = (await loadSiteConfig()).acts.filter((a) => a.isActive).map((a) => a.id);
  } catch (error) {
    // The other pages are still worth listing; the act pages come back on the next read.
    console.error(`sitemap: acts unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    activeActIds = [];
  }
  return sitemapEntries(siteBaseUrl(), activeActIds);
}
