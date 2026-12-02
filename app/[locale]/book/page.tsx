// Book page (plan section 9.2). The heading renders immediately; the wizard
// streams in once settings are read, because they can change at any time.
import type { Metadata } from "next";
import { DateTime } from "luxon";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { BookingWizard } from "@/components/booking/booking-wizard";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { routing, type Locale } from "@/i18n/routing";
import { supabaseAvailabilityData } from "@/lib/availability-data";
import { publicPageMetadata } from "@/lib/seo-metadata";
import { toPublicBookingConfig, type PublicBookingConfig } from "@/lib/booking-wizard";

export async function generateMetadata({ params }: PageProps<"/[locale]/book">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  return publicPageMetadata(locale, "book");
}

export default async function BookPage({ params }: PageProps<"/[locale]/book">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("Book");

  return (
    <>
      <SiteHeader locale={locale} path="/book" />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pt-10 sm:pt-14">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
        <h1 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">{t("heading")}</h1>
        <p className="mt-3 max-w-2xl text-text-secondary">{t("intro")}</p>
        <Suspense fallback={<p className="mt-8 text-text-secondary">{t("loadingDates")}</p>}>
          <WizardLoader locale={locale} />
        </Suspense>
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}

/** The page takes no query parameters: there is no act to preselect (piano only). */
async function WizardLoader({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Book" });

  let config: PublicBookingConfig;
  try {
    config = toPublicBookingConfig(await supabaseAvailabilityData.loadConfig(), locale, DateTime.utc());
  } catch (error) {
    console.error(`book page: settings unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return (
      <p role="alert" className="mt-8 rounded-card border border-divider bg-surface p-6 text-text-secondary">
        {t("loadError")}
      </p>
    );
  }

  if (!config.act) {
    // No active act in admin Settings: nothing can be booked, so say so instead of an empty calendar.
    console.error("book page: no active act in settings");
    return (
      <p role="alert" className="mt-8 rounded-card border border-divider bg-surface p-6 text-text-secondary">
        {t("loadError")}
      </p>
    );
  }
  return <BookingWizard config={config} act={config.act} locale={locale} />;
}
