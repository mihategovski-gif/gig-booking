"use client";

// The review form (plan sections 9.1 and 11, step 3): star rating, text (up to
// 1,000 characters), display name (prefilled, editable), honeypot, submit.
// The stars are real radio buttons, so they work with the keyboard (arrow
// keys) and screen readers. All text the client types is shown back only
// through React, which escapes it.

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { StarIcon } from "@/components/site/stars";
import { DISPLAY_NAME_MAX, REVIEW_BODY_MAX } from "@/lib/review-limits";

type Field = "rating" | "body" | "displayName";
type Outcome = "form" | "sent" | "used" | "invalid";

export function ReviewForm({ token, locale, suggestedName }: { token: string; locale: "mk" | "en"; suggestedName: string }) {
  const t = useTranslations("Review");
  const formRef = useRef<HTMLFormElement>(null);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");
  const [displayName, setDisplayName] = useState(suggestedName);
  const [website, setWebsite] = useState("");
  const [invalid, setInvalid] = useState<Field[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>("form");

  const firstInvalid = (["rating", "body", "displayName"] as Field[]).find((f) => invalid.includes(f));
  useEffect(() => {
    if (firstInvalid) formRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid}"]`)?.focus();
  }, [firstInvalid, formError]);
  useEffect(() => {
    if (outcome !== "form") resultRef.current?.focus();
  }, [outcome]);

  function check(): Field[] {
    const bad: Field[] = [];
    if (rating < 1 || rating > 5) bad.push("rating");
    if (!body.trim() || body.trim().length > REVIEW_BODY_MAX) bad.push("body");
    if (!displayName.trim() || displayName.trim().length > DISPLAY_NAME_MAX) bad.push("displayName");
    return bad;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const bad = check();
    setInvalid(bad);
    if (bad.length) {
      setFormError(t("errors.summary"));
      return;
    }
    setFormError(null);
    setSending(true);
    let status = 0;
    let reply: { fieldErrors?: Record<string, string[]> } = {};
    try {
      const res = await fetch(`/api/review/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating, body, displayName, website }),
        cache: "no-store",
      });
      status = res.status;
      reply = await res.json().catch(() => ({}));
    } catch {
      status = 0;
    }
    setSending(false);
    if (status === 201) return setOutcome("sent");
    if (status === 409) return setOutcome("used");
    if (status === 404) return setOutcome("invalid");
    if (status === 400 && reply.fieldErrors) {
      const fields = Object.keys(reply.fieldErrors).filter((f): f is Field => f === "rating" || f === "body" || f === "displayName");
      setInvalid(fields);
      return setFormError(t("errors.summary"));
    }
    setFormError(status === 429 ? t("errors.tooMany") : t("errors.generic"));
  }

  if (outcome !== "form") {
    const heading = outcome === "sent" ? t("thanksHeading") : outcome === "used" ? t("usedHeading") : t("invalidHeading");
    const text = outcome === "sent" ? t("thanks") : outcome === "used" ? t("used") : t("invalid");
    return (
      <div className="mt-8 max-w-2xl rounded-card border border-accent p-6" data-testid="review-result" data-outcome={outcome}>
        <h2 ref={resultRef} tabIndex={-1} className="font-display text-2xl">
          {heading}
        </h2>
        <p className="mt-2 text-text-secondary">{text}</p>
        <a href={`/${locale}/reviews`} className="mt-6 inline-flex min-h-12 items-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110">
          {t("seeReviews")}
        </a>
      </div>
    );
  }

  const fieldClass = (bad: boolean) =>
    `mt-1 block w-full rounded-button border bg-bg px-3 py-3 text-text placeholder:text-muted focus:border-accent ${bad ? "border-accent-2" : "border-divider"}`;
  const errorLine = (field: Field) =>
    invalid.includes(field) && (
      <p id={`${field}-error`} className="mt-1 text-sm text-text">
        <span aria-hidden="true" className="mr-1 text-accent-2">
          !
        </span>
        {t(`errors.${field}`)}
      </p>
    );

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="mt-8 max-w-2xl" aria-describedby={formError ? "form-error" : undefined}>
      <fieldset aria-describedby={invalid.includes("rating") ? "rating-error" : undefined}>
        <legend className="text-sm font-semibold">{t("rating")}</legend>
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {[1, 2, 3, 4, 5].map((n) => (
            <label
              key={n}
              className="relative inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-button has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent [&_svg]:h-8 [&_svg]:w-8"
            >
              <input
                type="radio"
                name="rating"
                value={n}
                checked={rating === n}
                onChange={() => setRating(n)}
                className="sr-only"
              />
              <span className="sr-only">{t("starLabel", { rating: n })}</span>
              <StarIcon filled={n <= rating} />
            </label>
          ))}
          <span className="ml-2 text-text-secondary" aria-hidden="true" data-testid="rating-word">
            {rating ? t(`ratingWords.${rating}` as "ratingWords.1") : ""}
          </span>
        </div>
        {errorLine("rating")}
      </fieldset>

      <div className="mt-6">
        <label htmlFor="body" className="text-sm font-semibold">
          {t("body")}
        </label>
        <textarea
          id="body"
          name="body"
          rows={6}
          value={body}
          maxLength={REVIEW_BODY_MAX}
          required
          onChange={(e) => setBody(e.target.value)}
          aria-invalid={invalid.includes("body") || undefined}
          aria-describedby={["body-hint", invalid.includes("body") ? "body-error" : null].filter(Boolean).join(" ")}
          className={fieldClass(invalid.includes("body"))}
        />
        <p id="body-hint" className="mt-1 flex flex-wrap justify-between gap-2 text-sm text-text-secondary">
          <span>{t("bodyHint")}</span>
          <span>{t("counter", { count: body.length, max: REVIEW_BODY_MAX })}</span>
        </p>
        {errorLine("body")}
      </div>

      <div className="mt-6">
        <label htmlFor="displayName" className="text-sm font-semibold">
          {t("displayName")}
        </label>
        <input
          id="displayName"
          name="displayName"
          type="text"
          value={displayName}
          maxLength={DISPLAY_NAME_MAX}
          required
          onChange={(e) => setDisplayName(e.target.value)}
          aria-invalid={invalid.includes("displayName") || undefined}
          aria-describedby={["displayName-hint", invalid.includes("displayName") ? "displayName-error" : null].filter(Boolean).join(" ")}
          className={fieldClass(invalid.includes("displayName"))}
        />
        <p id="displayName-hint" className="mt-1 text-sm text-text-secondary">
          {t("displayNameHint")}
        </p>
        {errorLine("displayName")}
      </div>

      {/* Honeypot: hidden from people and screen readers, filled in by bots. */}
      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label htmlFor="website">{t("honeypot")}</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>

      <p className="mt-6 text-sm text-text-secondary">{t("publicNote")}</p>

      {formError && (
        <p id="form-error" role="alert" className="mt-6 rounded-button border border-accent-2 p-3">
          {formError}
        </p>
      )}

      <button
        type="submit"
        disabled={sending}
        aria-disabled={sending}
        className="mt-6 min-h-12 w-full rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110 disabled:cursor-wait disabled:opacity-70 sm:w-auto"
      >
        {sending ? t("sending") : t("submit")}
      </button>
    </form>
  );
}
