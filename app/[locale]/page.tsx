// Home page (plan section 9.1): top bar, hero with "Check availability" and
// "Hear the acts", a media area for the hero video, the two act cards, footer.
// The gallery items and newest reviews join this page with their milestones
// (11 and 8). Act cards link to the booking page with the act chosen until the
// act pages exist (milestone 12).
import { DateTime } from "luxon";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActIcon } from "@/components/site/icons";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { Link } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { loadSiteConfig } from "@/lib/site-data";

const sectionLabel = "text-xs font-semibold uppercase tracking-[0.2em] text-accent";

async function NowBookingLabel({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Home" });
  let zone = "Europe/Skopje";
  try {
    zone = (await loadSiteConfig()).settings.timezone;
  } catch {
    // The year is the same in nearly every case; the label must not fail the page.
  }
  return <>{t("label", { year: DateTime.now().setZone(zone).year })}</>;
}

async function ActCards({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Home" });
  let acts;
  try {
    acts = (await loadSiteConfig()).acts.filter((a) => a.isActive);
  } catch (error) {
    console.error(`home page: acts unavailable (${error instanceof Error ? error.message : "unknown error"})`);
    return <p className="mt-8 text-text-secondary">{t("actsLoadError")}</p>;
  }
  return (
    <ul className="mt-8 grid gap-6 md:grid-cols-2">
      {acts.map((act) => {
        const name = locale === "mk" ? act.nameMk : act.nameEn;
        const description = (locale === "mk" ? act.descriptionMk : act.descriptionEn).trim();
        const placeholder = t(act.id === "dj" || act.id === "piano" ? `actDescription.${act.id}` : "actDescription.other");
        return (
          <li key={act.id} className="flex flex-col rounded-card border border-divider bg-surface p-6">
            <ActIcon actId={act.id} />
            <h3 className="mt-4 font-display text-2xl">{name}</h3>
            <p className="mt-3 flex-1 whitespace-pre-line text-text-secondary">{description || placeholder}</p>
            <Link
              href={{ pathname: "/book", query: { acts: act.id } }}
              className="mt-6 inline-flex min-h-12 items-center self-start rounded-button border border-accent px-5 font-semibold text-text hover:bg-accent hover:text-bg"
            >
              {t("bookAct", { act: name })}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default async function HomePage({ params }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("Home");

  return (
    <>
      <SiteHeader locale={locale} path="/" />

      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4">
        <section className="grid items-center gap-10 py-12 sm:py-20 lg:grid-cols-[1.1fr_1fr]" aria-labelledby="hero-heading">
          <div>
            <p className={sectionLabel}>
              <Suspense fallback={t("labelNoYear")}>
                <NowBookingLabel locale={locale} />
              </Suspense>
            </p>
            <h1 id="hero-heading" className="mt-4 font-display text-4xl leading-tight sm:text-6xl">
              {t("headline")}
            </h1>
            <p className="mt-6 max-w-xl text-lg text-text-secondary">{t("intro")}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/book" className="inline-flex min-h-12 items-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110">
                {t("checkAvailability")}
              </Link>
              <a href="#acts" className="inline-flex min-h-12 items-center rounded-button border border-divider px-6 text-text hover:border-muted">
                {t("hearTheActs")}
              </a>
            </div>
          </div>
          {/* Media area for the hero video. Until the artist provides one it shows its placeholder. */}
          <figure className="flex aspect-video items-center justify-center rounded-card border border-divider bg-surface p-6 text-center">
            <figcaption className="text-muted">
              <span className="sr-only">{t("heroMediaLabel")}: </span>
              {t("heroMedia")}
            </figcaption>
          </figure>
        </section>

        <section id="acts" className="scroll-mt-6 py-12" aria-labelledby="acts-heading">
          <p className={sectionLabel}>{t("actsLabel")}</p>
          <h2 id="acts-heading" className="mt-3 font-display text-3xl sm:text-4xl">
            {t("actsHeading")}
          </h2>
          <p className="mt-3 max-w-2xl text-text-secondary">{t("actsIntro")}</p>
          <Suspense fallback={<div className="mt-8 h-64 rounded-card border border-divider bg-surface" aria-hidden="true" />}>
            <ActCards locale={locale} />
          </Suspense>
        </section>
      </main>

      <SiteFooter locale={locale} />
    </>
  );
}
