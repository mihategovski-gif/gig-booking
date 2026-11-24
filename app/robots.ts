// robots.txt (plan section 22): public pages allowed; /admin, /api, booking
// status pages and review-link pages disallowed. The sitemap address comes
// from APP_URL at request time.
import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { robotsRules, siteBaseUrl } from "@/lib/seo";

export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection();
  return robotsRules(siteBaseUrl());
}
