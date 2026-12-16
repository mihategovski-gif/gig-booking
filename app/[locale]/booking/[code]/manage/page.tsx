// Manage booking (plan sections 9.1 and 24): opened only from the one-time
// link emailed from the status page. Shows the booking, the last day for
// online changes, "Change date or time" and "Cancel the gig" ("Withdraw the
// request" while pending). Opening the page changes nothing; each action needs
// a confirm click. A friendly message for a link that is unknown, expired or
// used. Private: noindex, and no Referer leaves the page, so the token in its
// address goes nowhere else.
import type { Metadata } from "next";
import { hasLocale } from "next-intl";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { ManageBooking } from "@/components/booking/manage-booking";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { ContactDetails } from "@/components/site/contact-details";
import { Link } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { normaliseCode } from "@/lib/booking-status";
import { CHANGE_LINK_MINUTES, CHANGE_TOKEN } from "@/lib/client-changes";
import { clientViewJson } from "@/lib/client-changes-api";
import { clientChangeService } from "@/lib/client-changes-data";
import { privatePageMetadata } from "@/lib/seo-metadata";
import { loadSiteConfig } from "@/lib/site-data";

export async function generateMetadata({ params }: PageProps<"/[locale]/booking/[code]/manage">): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  return { ...(await privatePageMetadata(locale, "manage")), referrer: "no-referrer" };
}

function Message({ heading, children, testId }: { heading: string; children: ReactNode; testId: string }) {
  return (
    <div className="mt-10 max-w-2xl" data-testid={testId}>
      <h1 className="font-display text-3xl leading-tight sm:text-5xl">{heading}</h1>
      <div className="mt-4 space-y-4 text-text-secondary">{children}</div>
    </div>
  );
}

async function ManageContent({ locale, code: rawCode, token }: { locale: Locale; code: string; token: string }) {
  await connection();
  const t = await getTranslations({ locale, namespace: "Manage" });
  const s = await getTranslations({ locale, namespace: "Status" });
  const code = normaliseCode(rawCode);

  let result;
  let config;
  try {
    result = code && CHANGE_TOKEN.test(token) ? await clientChangeService().view(code, token) : null;
    config = await loadSiteConfig();
  } catch (error) {
    console.error(`manage page: unavailable (${error instanceof Error ? error.name : "unknown error"})`);
    return (
      <Message heading={t("heading")} testId="manage-error">
        <p role="alert">{s("loadError")}</p>
      </Message>
    );
  }
  const contact = { email: config.settings.contactEmail, phone: config.settings.contactPhone };

  if (!result || !result.ok || !code) {
    return (
      <Message heading={t("invalidHeading")} testId="manage-invalid">
        <p>{t("invalidBody", { minutes: CHANGE_LINK_MINUTES })}</p>
        {code && (
          <Link
            href={`/booking/${code}`}
            className="inline-flex min-h-12 items-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110"
          >
            {t("toStatus")}
          </Link>
        )}
      </Message>
    );
  }

  return (
    <>
      <p className="mt-10 text-xs font-semibold uppercase tracking-[0.2em] text-accent">{t("label")}</p>
      <h1 className="mt-3 font-display text-3xl leading-tight sm:text-5xl">{t("heading")}</h1>
      <ManageBooking code={code} token={token} locale={locale} initial={clientViewJson(result)} />
      <div className="mt-8 max-w-2xl text-text-secondary">
        <ContactDetails locale={locale} {...contact} />
      </div>
    </>
  );
}

async function ManagePage({
  params,
  searchParams,
}: {
  params: PageProps<"/[locale]/booking/[code]/manage">["params"];
  searchParams: PageProps<"/[locale]/booking/[code]/manage">["searchParams"];
}) {
  const { locale, code } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const raw = (await searchParams).token;
  const token = typeof raw === "string" ? raw : "";
  return (
    <>
      <SiteHeader locale={locale} path={`/booking/${encodeURIComponent(code)}`} />
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 pb-16">
        <ManageContent locale={locale} code={code} token={token} />
      </main>
      <SiteFooter locale={locale} />
    </>
  );
}

export default function ManageBookingPage({ params, searchParams }: PageProps<"/[locale]/booking/[code]/manage">) {
  // The code and the link are only known at request time, so the whole page streams in.
  return (
    <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
      <ManagePage params={params} searchParams={searchParams} />
    </Suspense>
  );
}
