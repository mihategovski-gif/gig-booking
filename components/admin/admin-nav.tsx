"use client";
// Admin sidebar links. The counts are streamed in from the server.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

type Href = "/admin" | "/admin/gigs" | "/admin/blocks" | "/admin/enquiries" | "/admin/gallery" | "/admin/reviews" | "/admin/settings";

export function AdminNav({
  pendingCount,
  enquiryCount,
  reviewCount,
}: {
  pendingCount: ReactNode;
  enquiryCount: ReactNode;
  reviewCount: ReactNode;
}) {
  const t = useTranslations("Admin.nav");
  const pathname = usePathname();
  const items: { href: Href; label: string; extra?: ReactNode }[] = [
    { href: "/admin", label: t("requests"), extra: pendingCount },
    { href: "/admin/gigs", label: t("gigs") },
    { href: "/admin/blocks", label: t("blocks") },
    { href: "/admin/enquiries", label: t("enquiries"), extra: enquiryCount },
    { href: "/admin/gallery", label: t("gallery") },
    { href: "/admin/reviews", label: t("reviews"), extra: reviewCount },
    { href: "/admin/settings", label: t("settings") },
  ];
  return (
    <nav aria-label={t("label")}>
      <ul className="flex flex-wrap gap-1 md:flex-col">
        {items.map((item) => {
          const current = pathname === item.href;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={current ? "page" : undefined}
                className={`flex min-h-11 items-center justify-between gap-3 rounded-button px-3 ${
                  current ? "bg-bg text-text" : "text-text-secondary hover:text-text"
                }`}
              >
                <span>{item.label}</span>
                {item.extra}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
