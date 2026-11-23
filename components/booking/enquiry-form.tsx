"use client";

// "Ask anyway" (plan section 23): a question about a date that shows no free
// slot. Opened from the link under the calendar on the Book page, with the
// acts and length already chosen there. It never holds a slot and has no
// status page: the confirmation below, and the email, say plainly that it is a
// question and not a booking (edge case 17).
//
// All text the client types is shown back only through React, which escapes it.

import { DateTime } from "luxon";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import type { PublicBookingConfig } from "@/lib/booking-wizard";
import { ENQUIRY_FIELDS, ENQUIRY_LIMITS, enquiryRequestSchema, invalidEnquiryFields, type EnquiryField } from "@/lib/enquiry-request";

type Locale = "mk" | "en";

interface Values {
  desiredDate: string;
  acts: string[];
  /** "" = not sure */
  hours: string;
  preferredStart: string;
  clientName: string;
  email: string;
  phone: string;
  message: string;
  consent: boolean;
  /** Honeypot. */
  website: string;
}

export function EnquiryForm({
  config,
  locale,
  initial,
  onBack,
}: {
  config: PublicBookingConfig;
  locale: Locale;
  initial: { acts: string[]; hours: number | null; date: string | null };
  onBack: () => void;
}) {
  const t = useTranslations("Enquiry");
  const b = useTranslations("Book");
  const c = useTranslations("Calendar");
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sentRef = useRef<HTMLHeadingElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const [values, setValues] = useState<Values>({
    desiredDate: initial.date ?? "",
    acts: initial.acts,
    hours: initial.hours != null && config.hourOptions.includes(initial.hours) ? String(initial.hours) : "",
    preferredStart: "",
    clientName: "",
    email: "",
    phone: "",
    message: "",
    consent: false,
    website: "",
  });
  const [invalid, setInvalid] = useState<EnquiryField[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<{ date: string; email: string } | null>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  useEffect(() => {
    if (sent) sentRef.current?.focus();
  }, [sent]);
  // After a failed check, move focus to the first field that needs attention.
  const firstInvalid = ENQUIRY_FIELDS.find((f) => invalid.includes(f));
  useEffect(() => {
    if (firstInvalid) formRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid}"]`)?.focus();
  }, [firstInvalid, formError]);

  const num = (n: number) => String(n).replace(".", c("decimalSeparator"));
  const longDate = (iso: string) => {
    const d = DateTime.fromISO(iso, { zone: "utc" });
    return c("dateLong", { weekday: c(`weekdaysLong.${d.weekday}`), day: d.day, month: c(`months.${d.month}`), year: d.year });
  };

  function set<K extends keyof Values>(field: K, value: Values[K]) {
    setValues((v) => ({ ...v, [field]: value }));
    setInvalid((list) => list.filter((f) => f !== field));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    setFormError(null);

    const parsed = enquiryRequestSchema.safeParse({
      desiredDate: values.desiredDate,
      acts: values.acts,
      hours: values.hours === "" ? null : Number(values.hours),
      preferredStart: values.preferredStart || null,
      clientName: values.clientName,
      email: values.email,
      phone: values.phone,
      message: values.message,
      locale,
      consent: values.consent,
      website: values.website,
    });
    const outOfRange =
      parsed.success && (parsed.data.desiredDate < config.firstDate || parsed.data.desiredDate > config.lastDate);
    if (!parsed.success || outOfRange) {
      const fields = parsed.success ? (["desiredDate"] as EnquiryField[]) : invalidEnquiryFields(z.flattenError(parsed.error).fieldErrors);
      setInvalid(fields);
      setFormError(fields.length > 0 ? t("errors.summary") : t("errors.generic"));
      return;
    }
    setInvalid([]);
    setSending(true);

    try {
      const res = await fetch("/api/enquiries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.status === 201) {
        setSent({ date: parsed.data.desiredDate, email: parsed.data.email });
        setSending(false);
        return;
      }
      if (res.status === 400 && body && typeof body.fieldErrors === "object" && body.fieldErrors) {
        const fields = invalidEnquiryFields(body.fieldErrors as Record<string, unknown>);
        setInvalid(fields);
        setFormError(fields.length > 0 ? t("errors.summary") : t("errors.generic"));
      } else if (res.status === 429) {
        setFormError(t("errors.tooMany"));
      } else {
        setFormError(t("errors.generic"));
      }
    } catch {
      setFormError(t("errors.generic"));
    }
    setSending(false);
  }

  // --- confirmation -------------------------------------------------------------
  if (sent) {
    return (
      <section className="mt-8 rounded-card border border-divider bg-surface p-6 pb-8" data-testid="enquiry-sent">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-text-secondary">{t("label")}</p>
        <h2 ref={sentRef} tabIndex={-1} className="mt-2 font-display text-2xl sm:text-3xl">
          {t("sentHeading")}
        </h2>
        <p className="mt-4">{t("sent", { date: longDate(sent.date) })}</p>
        <p className="mt-4 border-l-4 border-accent pl-3 font-semibold">{t("sentNotABooking")}</p>
        <p className="mt-4 text-text-secondary">
          {t.rich("sentEmail", { email: sent.email, strong: (chunks) => <strong className="text-text">{chunks}</strong> })}
        </p>
        <button
          type="button"
          onClick={onBack}
          className="mt-6 min-h-12 rounded-button border border-divider px-5 text-text hover:border-muted"
        >
          {t("back")}
        </button>
      </section>
    );
  }

  // --- form ---------------------------------------------------------------------
  const fieldClass = (bad: boolean) =>
    `mt-1 block w-full rounded-button border bg-bg px-3 py-3 text-text placeholder:text-muted focus:border-accent ${
      bad ? "border-accent-2" : "border-divider"
    }`;
  const errorText = (field: EnquiryField) =>
    invalid.includes(field) && (
      <p id={`${id}-${field}-error`} className="mt-1 text-sm text-text">
        <span aria-hidden="true" className="mr-1 text-accent-2">
          !
        </span>
        {t(`errors.${field}`)}
      </p>
    );
  const describedBy = (field: EnquiryField, hint = false) =>
    [hint ? `${id}-${field}-hint` : null, invalid.includes(field) ? `${id}-${field}-error` : null].filter(Boolean).join(" ") || undefined;
  const textInput = (
    field: "clientName" | "email" | "phone",
    props: { type: string; autoComplete: string; inputMode?: "email" | "tel"; maxLength: number; required: boolean },
  ) => (
    <div>
      <label htmlFor={`${id}-${field}`} className="text-sm font-semibold">
        {t(field)}
      </label>
      <input
        id={`${id}-${field}`}
        name={field}
        {...props}
        value={values[field]}
        onChange={(e) => set(field, e.target.value)}
        aria-invalid={invalid.includes(field) || undefined}
        aria-describedby={describedBy(field)}
        className={fieldClass(invalid.includes(field))}
      />
      {errorText(field)}
    </div>
  );

  return (
    <section className="mt-8 pb-16" aria-labelledby={`${id}-heading`} data-testid="enquiry-form">
      <button
        type="button"
        onClick={onBack}
        disabled={sending}
        className="min-h-11 rounded-button border border-divider px-4 text-text-secondary hover:text-text disabled:opacity-50"
      >
        ‹ {t("back")}
      </button>
      <h2 id={`${id}-heading`} ref={headingRef} tabIndex={-1} className="mt-6 font-display text-2xl sm:text-3xl">
        {t("heading")}
      </h2>
      <p className="mt-3 max-w-2xl text-text-secondary">{t("intro")}</p>
      <p className="mt-4 max-w-2xl border-l-4 border-accent pl-3 font-semibold" data-testid="enquiry-not-a-booking">
        {t("notABooking")}
      </p>

      <form ref={formRef} onSubmit={submit} noValidate className="mt-6" aria-describedby={formError ? `${id}-form-error` : undefined}>
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-desiredDate`} className="text-sm font-semibold">
              {t("desiredDate")}
            </label>
            <input
              id={`${id}-desiredDate`}
              name="desiredDate"
              type="date"
              required
              min={config.firstDate}
              max={config.lastDate}
              value={values.desiredDate}
              onChange={(e) => set("desiredDate", e.target.value)}
              aria-invalid={invalid.includes("desiredDate") || undefined}
              aria-describedby={describedBy("desiredDate", true)}
              className={fieldClass(invalid.includes("desiredDate"))}
            />
            <p id={`${id}-desiredDate-hint`} className="mt-1 text-sm text-text-secondary">
              {t("desiredDateHint", { date: longDate(config.lastDate) })}
            </p>
            {errorText("desiredDate")}
          </div>

          <div>
            <label htmlFor={`${id}-preferredStart`} className="text-sm font-semibold">
              {t("preferredStart")}
            </label>
            <input
              id={`${id}-preferredStart`}
              name="preferredStart"
              type="time"
              value={values.preferredStart}
              onChange={(e) => set("preferredStart", e.target.value)}
              aria-invalid={invalid.includes("preferredStart") || undefined}
              aria-describedby={describedBy("preferredStart")}
              className={fieldClass(invalid.includes("preferredStart"))}
            />
            {errorText("preferredStart")}
          </div>

          <fieldset aria-describedby={describedBy("acts")}>
            <legend className="text-sm font-semibold">{t("acts")}</legend>
            <div className="mt-1 flex flex-wrap gap-x-6">
              {config.acts.map((act) => (
                <label key={act.id} className="flex min-h-11 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    name="acts"
                    value={act.id}
                    checked={values.acts.includes(act.id)}
                    onChange={(e) =>
                      set(
                        "acts",
                        config.acts.map((a) => a.id).filter((a) => (a === act.id ? e.target.checked : values.acts.includes(a))),
                      )
                    }
                    className="size-5 accent-accent"
                  />
                  {act.name}
                </label>
              ))}
            </div>
            {errorText("acts")}
          </fieldset>

          <div>
            <label htmlFor={`${id}-hours`} className="text-sm font-semibold">
              {t("hours")}
            </label>
            <select
              id={`${id}-hours`}
              name="hours"
              value={values.hours}
              onChange={(e) => set("hours", e.target.value)}
              aria-invalid={invalid.includes("hours") || undefined}
              aria-describedby={describedBy("hours")}
              className={fieldClass(invalid.includes("hours"))}
            >
              <option value="">{t("hoursNotSure")}</option>
              {config.hourOptions.map((h) => (
                <option key={h} value={String(h)}>
                  {b("hoursValue", { hours: num(h) })}
                </option>
              ))}
            </select>
            {errorText("hours")}
          </div>

          {textInput("clientName", { type: "text", autoComplete: "name", maxLength: ENQUIRY_LIMITS.clientName, required: true })}
          {textInput("email", { type: "email", autoComplete: "email", inputMode: "email", maxLength: ENQUIRY_LIMITS.email, required: true })}
          {textInput("phone", { type: "tel", autoComplete: "tel", inputMode: "tel", maxLength: ENQUIRY_LIMITS.phone, required: false })}

          <div className="sm:col-span-2">
            <label htmlFor={`${id}-message`} className="text-sm font-semibold">
              {t("message")}
            </label>
            <textarea
              id={`${id}-message`}
              name="message"
              rows={4}
              maxLength={ENQUIRY_LIMITS.message}
              value={values.message}
              onChange={(e) => set("message", e.target.value)}
              aria-invalid={invalid.includes("message") || undefined}
              aria-describedby={describedBy("message", true)}
              className={fieldClass(invalid.includes("message"))}
            />
            <p id={`${id}-message-hint`} className="mt-1 text-sm text-text-secondary">
              {t("messageHint")}
            </p>
            {errorText("message")}
          </div>
        </div>

        {/* Honeypot: hidden from people and screen readers, filled in by bots. */}
        <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
          <label htmlFor={`${id}-website`}>{t("honeypot")}</label>
          <input
            id={`${id}-website`}
            name="website"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={values.website}
            onChange={(e) => set("website", e.target.value)}
          />
        </div>

        <div className="mt-6">
          <label className="flex min-h-11 cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              name="consent"
              checked={values.consent}
              onChange={(e) => set("consent", e.target.checked)}
              aria-invalid={invalid.includes("consent") || undefined}
              aria-describedby={describedBy("consent")}
              className="mt-1 size-5 shrink-0 accent-accent"
            />
            <span className="text-text-secondary">
              {t.rich("consent", {
                link: (chunks) => (
                  <a href={`/${locale}/privacy`} target="_blank" rel="noopener" className="text-accent underline underline-offset-2">
                    {chunks}
                  </a>
                ),
              })}
            </span>
          </label>
          {errorText("consent")}
        </div>

        {formError && (
          <p id={`${id}-form-error`} role="alert" className="mt-6 rounded-button border border-accent-2 p-3">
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
    </section>
  );
}
