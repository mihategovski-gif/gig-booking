// Footer shared by the public pages: artist name, privacy link and the social
// links from settings (plan sections 4 and 9.1). Platforms without an address
// are not shown. Plain text links with a generic external-link icon.
import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { Suspense } from "react";
import { ExternalLinkIcon } from "@/components/site/icons";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";
import { loadSiteConfig } from "@/lib/site-data";

/** Only https links are stored (admin settings check this); anything else is skipped. */
function safeLinks(links: Record<string, string>): [string, string][] {
  return Object.entries(links).filter(([, url]) => {
    try {
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  });
}

async function SocialLinks({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Footer" });
  let links: [string, string][] = [];
  try {
    links = safeLinks((await loadSiteConfig()).settings.socialLinks);
  } catch {
    return null; // The footer stays useful without them.
  }
  if (links.length === 0) return null;
  return (
    <nav aria-label={t("social")}>
      <ul className="flex flex-wrap gap-x-2 gap-y-1">
        {links.map(([platform, url]) => (
          <li key={platform}>
            <a href={url} rel="noopener noreferrer me" className="inline-flex min-h-11 items-center gap-1.5 rounded-button px-2 text-text-secondary hover:text-text">
              {platform}
              <ExternalLinkIcon />
              <span className="sr-only">{t("external")}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

async function Copyright({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Footer" });
  return <>{t("copyright", { year: new Date().getUTCFullYear() })}</>;
}

export async function SiteFooter({ locale }: { locale: Locale }) {
  const t = await getTranslations({ locale, namespace: "Footer" });
  return (
    <footer className="mt-16 border-t border-divider">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-text-secondary">
          <Suspense fallback={null}>
            <Copyright locale={locale} />
          </Suspense>
        </p>
        <Suspense fallback={null}>
          <SocialLinks locale={locale} />
        </Suspense>
        <Link href="/privacy" className="inline-flex min-h-11 items-center text-text-secondary underline underline-offset-4 hover:text-text">
          {t("privacy")}
        </Link>
      </div>
    </footer>
  );
}
