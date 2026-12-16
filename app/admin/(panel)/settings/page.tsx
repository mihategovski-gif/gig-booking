// /admin/settings: everything in plan section 4 (section 9.3).
import type { Metadata } from "next";
import { Suspense } from "react";
import { SettingsForm } from "@/components/admin/settings-form";
import { settingsWarnings } from "@/lib/admin-api";
import { isAdminEmail } from "@/lib/admin-auth";
import { supabaseSettingsStore } from "@/lib/admin-data";
import { toSettingsForm } from "@/lib/admin-settings";
import { requireAdminPage } from "@/lib/admin-session";
import { adminT } from "@/lib/admin-view";
import mk from "@/messages/mk.json";

export const metadata: Metadata = { title: adminT("settings.title") };

export default function SettingsPage() {
  return (
    <>
      <h1 className="font-display text-3xl">{adminT("settings.heading")}</h1>
      <Suspense fallback={<p className="mt-6 text-text-secondary">{adminT("common.loading")}</p>}>
        <Settings />
      </Suspense>
    </>
  );
}

async function Settings() {
  await requireAdminPage();
  const settings = await supabaseSettingsStore.load();
  const names = mk.Calendar.weekdaysLong as Record<string, string>;
  const weekdays = [1, 2, 3, 4, 5, 6, 7].map((d) => names[String(d)]);
  const warnings = settingsWarnings(settings, (email) => isAdminEmail(email, process.env.ADMIN_EMAIL));
  return <SettingsForm initial={toSettingsForm(settings)} warnings={warnings} weekdays={weekdays} />;
}
