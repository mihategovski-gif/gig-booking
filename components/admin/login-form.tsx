"use client";
// Admin login (plan sections 8.2 and 9.3). After sending, it always shows the
// same neutral message: the page never learns whether the address has access.
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { btnPrimary, input, label, sendJson } from "./ui";

type State = "idle" | "sending" | "sent" | "invalid" | "failed";

export function LoginForm() {
  const t = useTranslations("Admin.login");
  const error = useSearchParams().get("error");
  const [state, setState] = useState<State>("idle");

  return (
    <form
      noValidate
      className="mt-6 space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const email = String(new FormData(form).get("email") ?? "").trim();
        if (!form.checkValidity() || !email) return setState("invalid");
        setState("sending");
        const reply = await sendJson("/api/admin/login", "POST", { email });
        setState(reply.status === 200 ? "sent" : reply.status === 400 ? "invalid" : "failed");
      }}
    >
      {error && state === "idle" && (
        <p role="alert" className="rounded-card border border-accent-2 p-4 text-text-secondary">
          {t(error === "browser" ? "errorBrowser" : "errorLink")}
        </p>
      )}
      <label className={label}>
        {t("email")}
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          className={input}
          aria-invalid={state === "invalid"}
        />
      </label>
      <button type="submit" className={`${btnPrimary} w-full`} disabled={state === "sending"}>
        {state === "sending" ? t("sending") : t("submit")}
      </button>
      <p aria-live="polite" className="min-h-6 text-text-secondary" data-testid="login-message">
        {state === "sent" && t("sent")}
        {state === "invalid" && t("invalid")}
        {state === "failed" && t("failed")}
      </p>
    </form>
  );
}
