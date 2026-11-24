// Privacy page (plan sections 9.1 and 14): what is stored, why, who else
// handles it and for how long. The booking form's consent checkbox links here.
// The hold time and the retention period come from settings, so the page
// always states what the site actually does. All text is in the message files.
import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { routing, type Locale } from "@/i18n/routing";
import { loadSiteConfig } from "@/lib/site-data";

export async function generateMetadata({ params }: PageProps<"/[locale]/privacy">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "Privacy" });
  return { title: t("metaTitle"), description: t("metaDescription") };
}

function Section({ id, heading, children }: { id: string; heading: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-10">
      <h2 id={id} className="font-display text-2xl">
        {heading}
      </h2>
      <div className="mt-3 space-y-3 text-text-secondary">{children}</div>
    </section>
  );
}

const list = "list-disc space-y-2 pl-6 marker:text-accent";

/** The "How long" list. The numbers come from settings; seed defaults if they cannot be read. */
async function HowLong({ locale }: { locale: Locale }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Privacy.howLong" });
  let hours = 72;
  let months = 12;
  let enquiryMonths = 12;
  try {
    const { settings } = await loadSiteConfig();
    hours = settings.pendingExpiryHours;
    months = settings.retentionMonths;
    enquiryMonths = settings.enquiryRetentionMonths;
  } catch (error) {
    console.error(`privacy page: settings unavailable (${error instanceof Error ? error.message : "unknown error"})`);
  }
  return (
    <ul className={list} data-testid="privacy-how-long">
      <li>{t("pending", { hours })}</li>
      <li>{t("finished", { months })}</li>
      <li>{t("accepted")}</li>
      <li>{t("reviews")}</li>
      <li>{t("enquiries", { months: enquiryMonths })}</li>
      <li>{t("emails")}</li>
      <li>{t("ip")}</li>
    </ul>
  );
}

export default async function PrivacyPage({ params }: PageProps<"/[locale]/privacy">) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("Privacy");

  return (
    <>
      <SiteHeader locale={locale} path="/privacy" />
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 pt-10 sm:pt-14">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
        <h1 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">{t("heading")}</h1>
        <p className="mt-3 text-sm text-muted">{t("updated")}</p>
        <p className="mt-6 text-lg text-text-secondary">{t("intro")}</p>

        <Section id="who" heading={t("who.heading")}>
          <p>{t("who.body")}</p>
        </Section>

        <Section id="what" heading={t("what.heading")}>
          <p>{t("what.intro")}</p>
          <ul className={list}>
            <li>{t("what.contact")}</li>
            <li>{t("what.event")}</li>
            <li>{t("what.booking")}</li>
            <li>{t("what.record")}</li>
            <li>{t("what.review")}</li>
            <li>{t("what.enquiry")}</li>
          </ul>
          <p>{t("what.nothingElse")}</p>
        </Section>

        <Section id="why" heading={t("why.heading")}>
          <p>{t("why.body")}</p>
          <p>{t("why.reviews")}</p>
          <p>{t("why.enquiries")}</p>
          <p>{t("why.never")}</p>
        </Section>

        <Section id="others" heading={t("others.heading")}>
          <p>{t("others.intro")}</p>
          <ul className={list}>
            <li>{t("others.supabase")}</li>
            <li>{t("others.google")}</li>
            <li>{t("others.resend")}</li>
            <li>{t("others.netlify")}</li>
          </ul>
          <p>{t("others.abroad")}</p>
        </Section>

        <Section id="how-long" heading={t("howLong.heading")}>
          <Suspense fallback={<p aria-busy="true">…</p>}>
            <HowLong locale={locale} />
          </Suspense>
        </Section>

        <Section id="gallery" heading={t("gallery.heading")}>
          <p>{t("gallery.body")}</p>
          <p>{t("gallery.videos")}</p>
        </Section>

        <Section id="cookies" heading={t("cookies.heading")}>
          <p>{t("cookies.body")}</p>
        </Section>

        <Section id="rights" heading={t("rights.heading")}>
          <p>{t("rights.body")}</p>
          <p>{t("rights.complain")}</p>
        </Section>

        <Section id="changes" heading={t("changes.heading")}>
          <p>{t("changes.body")}</p>
        </Section>
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}
