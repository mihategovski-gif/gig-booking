// Placeholder home page for milestone 1. The full home page is milestone 7.
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";

export default async function HomePage({ params }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const t = await getTranslations("Home");
  const h = await getTranslations("Header");
  const otherLocale = locale === "mk" ? "en" : "mk";

  return (
    <>
      <header className="border-b border-divider">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4">
          <span className="font-display text-xl">{h("artistName")}</span>
          <nav aria-label={h("languageSwitch")}>
            <Link
              href="/"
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

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-16 sm:py-24">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
        <h1 className="mt-4 font-display text-4xl leading-tight sm:text-6xl">{t("headline")}</h1>
        <p className="mt-6 max-w-2xl text-lg text-text-secondary">{t("intro")}</p>
        <div className="mt-10 max-w-2xl rounded-card border border-divider bg-surface p-6 text-text-secondary">
          {t("underConstruction")}
        </div>
      </main>
    </>
  );
}
