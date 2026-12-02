// Top bar shared by the public pages (plan section 9.1): a skip link, the
// artist name, links to the piano page, the gallery and the reviews, the MK/EN
// switch and "Check availability".
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";

/** `path` is the current page without the locale, so the MK/EN switch keeps the visitor on it. */
export async function SiteHeader({ locale, path }: { locale: Locale; path: string }) {
  const h = await getTranslations({ locale, namespace: "Header" });
  const otherLocale: Locale = locale === "mk" ? "en" : "mk";

  return (
    <header className="border-b border-divider">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-button focus:bg-accent focus:px-4 focus:py-3 focus:font-semibold focus:text-bg"
      >
        {h("skipToContent")}
      </a>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <Link href="/" className="inline-flex min-h-11 items-center font-display text-xl">
          {h("artistName")}
        </Link>
        <nav aria-label={h("nav")} className="flex flex-wrap items-center gap-x-1 gap-y-2">
          <Link
            href="/piano"
            aria-current={path === "/piano" ? "page" : undefined}
            className="inline-flex min-h-11 items-center rounded-button px-3 text-text-secondary hover:text-text aria-[current=page]:text-text"
          >
            {h("piano")}
          </Link>
          <Link
            href="/gallery"
            aria-current={path === "/gallery" ? "page" : undefined}
            className="inline-flex min-h-11 items-center rounded-button px-3 text-text-secondary hover:text-text aria-[current=page]:text-text"
          >
            {h("gallery")}
          </Link>
          <Link
            href="/reviews"
            aria-current={path === "/reviews" ? "page" : undefined}
            className="inline-flex min-h-11 items-center rounded-button px-3 text-text-secondary hover:text-text aria-[current=page]:text-text"
          >
            {h("reviews")}
          </Link>
          <Link
            href={path}
            locale={otherLocale}
            hrefLang={otherLocale}
            className="inline-flex min-h-11 items-center rounded-button px-3 text-sm text-text-secondary hover:text-text"
          >
            <span aria-hidden="true" className="mr-2 font-semibold uppercase tracking-widest">
              {otherLocale}
            </span>
            <span lang={otherLocale}>{h("switchTo")}</span>
          </Link>
          {path !== "/book" && (
            <Link
              href="/book"
              className="ml-1 inline-flex min-h-11 items-center rounded-button bg-accent px-4 text-sm font-semibold text-bg hover:brightness-110"
            >
              {h("checkAvailability")}
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}
