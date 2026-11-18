"use client";
// Sign out (plan section 8.2, rule 8): ends the session, then goes to the login page.
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { btnSecondary, sendJson } from "./ui";

export function SignOutButton() {
  const t = useTranslations("Admin.nav");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={`${btnSecondary} w-full`}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await sendJson("/api/admin/logout", "POST", {});
        // Whatever the answer (an expired session gives 401), the login page is next.
        router.replace("/admin/login");
        router.refresh();
      }}
    >
      {busy ? t("signingOut") : t("signOut")}
    </button>
  );
}
