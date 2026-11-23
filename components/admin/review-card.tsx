"use client";
// One review in admin (plan sections 9.3 and 11, step 4): the client's rating,
// text and display name (read only: the database refuses changes), the gig,
// Approve / Hide, and the optional public reply for published reviews.
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Stars } from "@/components/site/stars";
import type { ReviewView } from "@/lib/admin-view";
import { alertText, btnPrimary, btnSecondary, card, input, label, sendJson } from "./ui";

export function AdminReviewCard({ view }: { view: ReviewView }) {
  const t = useTranslations("Admin");
  const router = useRouter();
  const replyId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const [reply, setReply] = useState(view.artistReply ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // Links in the "new review" email open /admin/reviews#review-<id>; the card streams in after the hash was read.
  useEffect(() => {
    if (window.location.hash === `#review-${view.id}`) cardRef.current?.scrollIntoView({ block: "start" });
  }, [view.id]);

  async function send(action: "approve" | "hide" | "reply") {
    setBusy(true);
    setError(null);
    setSaved(false);
    const result = await sendJson(`/api/admin/reviews/${view.id}/${action}`, "POST", action === "reply" ? { reply: reply.trim() || null } : {});
    setBusy(false);
    if (result.status === 200) {
      if (action === "reply") setSaved(true);
      router.refresh();
      return;
    }
    setError(
      result.status === 401
        ? t("common.signedOut")
        : result.status === 404
          ? t("reviews.errors.not_found")
          : result.status === 400
            ? t("reviews.errors.reply")
            : t("common.unknownError"),
    );
  }

  const tone =
    view.status === "pending" ? "border-accent text-accent" : view.status === "approved" ? "border-text-secondary text-text" : "border-divider text-muted";

  return (
    <article ref={cardRef} id={`review-${view.id}`} className={`${card} scroll-mt-6`} data-testid="admin-review" data-code={view.code} data-status={view.status}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Stars rating={view.rating} label={t("reviews.stars", { rating: view.rating })} />
          <p className="mt-1 text-sm text-text-secondary">
            {t("reviews.shownAs")}: <span className="font-semibold text-text">{view.displayName}</span>
          </p>
        </div>
        <span className={`inline-flex items-center rounded-full border px-3 py-1 text-sm ${tone}`}>{view.statusLabel}</span>
      </div>

      <blockquote className="mt-4 whitespace-pre-line break-words">{view.body}</blockquote>

      <dl className="mt-4 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-text-secondary">{t("reviews.gig")}</dt>
        <dd>
          {view.gigLabel} · {view.actsLabel} · {view.eventType} · <span className="font-mono">{view.code}</span>
        </dd>
        <dt className="text-text-secondary">{t("reviews.client")}</dt>
        <dd>{view.clientName}</dd>
        <dt className="text-text-secondary">{t("reviews.received")}</dt>
        <dd>{view.receivedLabel}</dd>
      </dl>

      {view.status === "approved" && (
        <div className="mt-5">
          <label htmlFor={replyId} className={label}>
            {t("reviews.reply")}
          </label>
          <textarea
            id={replyId}
            value={reply}
            maxLength={1000}
            rows={3}
            onChange={(e) => {
              setReply(e.target.value);
              setSaved(false);
            }}
            aria-describedby={`${replyId}-hint`}
            className={input}
          />
          <p id={`${replyId}-hint`} className="mt-1 text-sm text-muted">
            {t("reviews.replyHint")}
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className={`mt-4 ${alertText}`}>
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="mt-4 text-text-secondary">
          {t("reviews.replySaved")}
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-3">
        {view.status !== "approved" && (
          <button type="button" className={btnPrimary} disabled={busy} onClick={() => void send("approve")}>
            {busy ? t("reviews.working") : view.status === "hidden" ? t("reviews.show") : t("reviews.approve")}
          </button>
        )}
        {view.status === "approved" && (
          <button type="button" className={btnPrimary} disabled={busy} onClick={() => void send("reply")}>
            {busy ? t("reviews.working") : t("reviews.saveReply")}
          </button>
        )}
        {view.status !== "hidden" && (
          <button type="button" className={btnSecondary} disabled={busy} onClick={() => void send("hide")}>
            {t("reviews.hide")}
          </button>
        )}
      </div>
    </article>
  );
}
