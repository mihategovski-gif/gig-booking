// /admin/login (plan sections 8.2 and 9.3).
import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "@/components/admin/login-form";
import { sectionLabel } from "@/components/admin/ui";
import { adminT } from "@/lib/admin-view";

export const metadata: Metadata = { title: adminT("login.title") };

export default function LoginPage() {
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 py-16">
      <p className={sectionLabel}>{adminT("title")}</p>
      <h1 className="mt-3 font-display text-3xl">{adminT("login.heading")}</h1>
      <p className="mt-3 text-text-secondary">{adminT("login.intro")}</p>
      <Suspense fallback={null}>
        <LoginForm />
      </Suspense>
    </main>
  );
}
