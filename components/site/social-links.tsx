// Social links from settings (plan sections 4, 9.1 and 15): plain text links
// with a generic external-link icon, no platform logos. Platforms without an
// address are not stored, so not shown. Until the artist adds links in admin
// Settings, a bracketed placeholder shows where they will appear.
import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { ExternalLinkIcon } from "@/components/site/icons";
import type { Locale } from "@/i18n/routing";
import { loadSiteConfig } from "@/lib/site-data";

/** Only https links are stored (admin settings check this); anything else is skipped. */
export function safeSocialLinks(links: Record<string, string>): [string, string][] {
  return Object.entries(links).filter(([, url]) => {
    try {
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  });
}

export async function SocialLinks({ locale, variant }: { locale: Locale; variant: "footer" | "strip" }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Footer" });
  let links: [string, string][];
  try {
    links = safeSocialLinks((await loadSiteConfig()).settings.socialLinks);
  } catch {
    return null; // The page stays useful without them.
  }
  if (links.length === 0) {
    return (
      <p className="text-muted" data-testid="social-placeholder">
        {t("socialPlaceholder")}
      </p>
    );
  }
  const linkClass =
    variant === "footer"
      ? "inline-flex min-h-11 items-center gap-1.5 rounded-button px-2 text-text-secondary hover:text-text"
      : "inline-flex min-h-11 items-center gap-1.5 rounded-button border border-divider px-4 text-text hover:border-accent";
  return (
    <nav aria-label={t("social")}>
      <ul className={`flex flex-wrap ${variant === "footer" ? "gap-x-2 gap-y-1" : "gap-3"}`}>
        {links.map(([platform, url]) => (
          <li key={platform}>
            <a href={url} rel="noopener noreferrer me" className={linkClass}>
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
