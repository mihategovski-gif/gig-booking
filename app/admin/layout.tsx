// Root layout of the admin area (plan section 9.3): Macedonian, never indexed.
import type { Metadata } from "next";
import { AdminIntl } from "@/components/admin/admin-intl";
import mk from "@/messages/mk.json";
import { inter, playfair } from "../fonts";
import "../globals.css";

export const metadata: Metadata = {
  title: { default: mk.Admin.title, template: `%s · ${mk.Admin.title}` },
  robots: { index: false, follow: false },
};

export default function AdminRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="mk" className={`${inter.variable} ${playfair.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <AdminIntl messages={{ Admin: mk.Admin }}>{children}</AdminIntl>
      </body>
    </html>
  );
}
