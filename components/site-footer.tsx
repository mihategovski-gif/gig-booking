// Footer shared by the public pages: artist name, privacy link and the social
// links from settings (plan sections 4 and 9.1), or their placeholder until
// the artist adds them.
import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { Suspense } from "react";
import { SocialLinks } from "@/components/site/social-links";
import { Link } from "@/i18n/navigation";
import type { Locale } from "@/i18n/routing";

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
          <SocialLinks locale={locale} variant="footer" />
        </Suspense>
        <Link href="/privacy" className="inline-flex min-h-11 items-center text-text-secondary underline underline-offset-4 hover:text-text">
          {t("privacy")}
        </Link>
      </div>
    </footer>
  );
}
