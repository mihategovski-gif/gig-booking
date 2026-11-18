// Placeholder home page for milestone 1. The full home page is milestone 7.
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { Link } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";

export default async function HomePage({ params }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);

  const t = await getTranslations("Home");

  return (
    <>
      <SiteHeader locale={locale} path="/" />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-16 sm:py-24">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
        <h1 className="mt-4 font-display text-4xl leading-tight sm:text-6xl">{t("headline")}</h1>
        <p className="mt-6 max-w-2xl text-lg text-text-secondary">{t("intro")}</p>
        <Link
          href="/book"
          className="mt-8 inline-flex min-h-12 items-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110"
        >
          {t("checkAvailability")}
        </Link>
        <div className="mt-10 max-w-2xl rounded-card border border-divider bg-surface p-6 text-text-secondary">
          {t("underConstruction")}
        </div>
      </main>
    </>
  );
}
