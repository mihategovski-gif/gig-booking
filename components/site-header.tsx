// Top bar shared by the public pages: artist name and the MK/EN switch.
// The full top bar (Acts, Gallery, Reviews links) comes with the home page in milestone 7.
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";

export async function SiteHeader({ locale, path }: { locale: Locale; path: "/" | "/book" }) {
  const h = await getTranslations({ locale, namespace: "Header" });
  const otherLocale: Locale = locale === "mk" ? "en" : "mk";

  return (
    <header className="border-b border-divider">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4">
        <Link href="/" className="font-display text-xl">
          {h("artistName")}
        </Link>
        <nav aria-label={h("languageSwitch")}>
          <Link
            href={path}
            locale={otherLocale}
            hrefLang={otherLocale}
            className="inline-flex min-h-11 items-center rounded-button px-3 text-sm text-text-secondary hover:text-text"
          >
            <span aria-hidden="true" className="mr-2 font-semibold uppercase tracking-widest">
              {otherLocale}
            </span>
            {h("switchTo")}
          </Link>
        </nav>
      </div>
    </header>
  );
}
