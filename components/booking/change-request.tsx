"use client";

// "Cancel or change" on the status page (plan section 24): asks the server to
// email a one-time change link to the booking's address. The answer is the
// same whatever happens, so the page always says the link is on its way.

import { useTranslations } from "next-intl";
import { useState } from "react";

export function ChangeRequest({
  code,
  email,
  mode,
  lastDate,
  minutes,
}: {
  code: string;
  email: string;
  /** accepted: cancel or move; pending: withdraw only. */
  mode: "accepted" | "pending";
  /** The last day for online changes, as text (accepted only). */
  lastDate: string | null;
  /** How long the emailed link works. */
  minutes: number;
}) {
  const t = useTranslations("Status.change");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");

  async function send() {
    setState("sending");
    try {
      const res = await fetch(`/api/bookings/${encodeURIComponent(code)}/manage-link`, { method: "POST", cache: "no-store" });
      setState(res.ok ? "sent" : "error");
    } catch {
      setState("error");
    }
  }

  return (
    <section aria-labelledby="change-heading" className="mt-8 max-w-2xl rounded-card border border-divider p-6" data-testid="change-request">
      <h2 id="change-heading" className="font-display text-2xl">
        {t("heading")}
      </h2>
      <p className="mt-2 text-text-secondary">{mode === "accepted" ? t("acceptedIntro", { date: lastDate ?? "" }) : t("pendingIntro")}</p>
      <p className="mt-2 text-sm text-text-secondary">{t("why")}</p>
      {state === "sent" ? (
        <p role="status" className="mt-4 font-semibold" data-testid="change-link-sent">
          {t("sent", { email, minutes })}
        </p>
      ) : (
        <>
          <button
            type="button"
            onClick={() => void send()}
            disabled={state === "sending"}
            className="mt-4 inline-flex min-h-12 items-center rounded-button border-2 border-accent px-6 font-semibold text-text hover:bg-accent/15 disabled:opacity-60"
            data-testid="change-request-button"
          >
            {state === "sending" ? t("sending") : mode === "accepted" ? t("button") : t("withdrawButton")}
          </button>
          {state === "error" && (
            <p role="alert" className="mt-3 border-l-4 border-accent-2 pl-3">
              {t("sendError")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
