"use client";

// Details step of the booking wizard (plan section 9.2). All text the client
// types is shown back only through React, which escapes it.

import { useTranslations } from "next-intl";
import { useEffect, useRef, type FormEvent } from "react";
import { BOOKING_LIMITS, DETAIL_FIELDS, type DetailField } from "@/lib/booking-request";

export interface DetailsValues {
  clientName: string;
  email: string;
  phone: string;
  eventType: string;
  venueName: string;
  venueAddress: string;
  guests: string;
  notes: string;
  consent: boolean;
  /** Honeypot. */
  website: string;
}

export const emptyDetails: DetailsValues = {
  clientName: "",
  email: "",
  phone: "",
  eventType: "",
  venueName: "",
  venueAddress: "",
  guests: "",
  notes: "",
  consent: false,
  website: "",
};

type TextField = Exclude<DetailField, "consent">;

const INPUTS: Record<
  TextField,
  { type: string; autoComplete?: string; inputMode?: "numeric" | "tel" | "email"; maxLength: number; required: boolean; hint?: "eventTypeHint" | "notesHint"; wide?: boolean }
> = {
  clientName: { type: "text", autoComplete: "name", maxLength: BOOKING_LIMITS.clientName, required: true },
  email: { type: "email", autoComplete: "email", inputMode: "email", maxLength: BOOKING_LIMITS.email, required: true },
  phone: { type: "tel", autoComplete: "tel", inputMode: "tel", maxLength: BOOKING_LIMITS.phone, required: true },
  eventType: { type: "text", maxLength: BOOKING_LIMITS.eventType, required: true, hint: "eventTypeHint" },
  venueName: { type: "text", maxLength: BOOKING_LIMITS.venueName, required: true },
  venueAddress: { type: "text", autoComplete: "street-address", maxLength: BOOKING_LIMITS.venueAddress, required: true },
  guests: { type: "text", inputMode: "numeric", maxLength: 6, required: false },
  notes: { type: "textarea", maxLength: BOOKING_LIMITS.notes, required: false, hint: "notesHint", wide: true },
};

export function DetailsForm({
  locale,
  values,
  onChange,
  invalid,
  formError,
  sending,
  onSubmit,
}: {
  locale: "mk" | "en";
  values: DetailsValues;
  onChange: <K extends keyof DetailsValues>(field: K, value: DetailsValues[K]) => void;
  invalid: DetailField[];
  formError: string | null;
  sending: boolean;
  onSubmit: (event: FormEvent) => void;
}) {
  const t = useTranslations("Book");
  const formRef = useRef<HTMLFormElement>(null);

  // After a failed check, move focus to the first field that needs attention.
  const firstInvalid = DETAIL_FIELDS.find((f) => invalid.includes(f));
  useEffect(() => {
    if (firstInvalid) formRef.current?.querySelector<HTMLElement>(`[name="${firstInvalid}"]`)?.focus();
  }, [firstInvalid, formError]);

  const fieldClass = (bad: boolean) =>
    `mt-1 block w-full rounded-button border bg-bg px-3 py-3 text-text placeholder:text-muted focus:border-accent ${
      bad ? "border-accent-2" : "border-divider"
    }`;

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="mt-6" aria-describedby={formError ? "form-error" : undefined}>
      <div className="grid gap-5 sm:grid-cols-2">
        {(Object.keys(INPUTS) as TextField[]).map((field) => {
          const spec = INPUTS[field];
          const bad = invalid.includes(field);
          const describedBy = [spec.hint ? `${field}-hint` : null, bad ? `${field}-error` : null].filter(Boolean).join(" ");
          const common = {
            id: field,
            name: field,
            value: values[field],
            maxLength: spec.maxLength,
            required: spec.required,
            "aria-invalid": bad || undefined,
            "aria-describedby": describedBy || undefined,
            className: fieldClass(bad),
          };
          return (
            <div key={field} className={spec.wide ? "sm:col-span-2" : undefined}>
              <label htmlFor={field} className="text-sm font-semibold">
                {t(field)}
              </label>
              {spec.type === "textarea" ? (
                <textarea {...common} rows={4} onChange={(e) => onChange(field, e.target.value)} />
              ) : (
                <input
                  {...common}
                  type={spec.type}
                  autoComplete={spec.autoComplete}
                  inputMode={spec.inputMode}
                  onChange={(e) => onChange(field, e.target.value)}
                />
              )}
              {spec.hint && (
                <p id={`${field}-hint`} className="mt-1 text-sm text-text-secondary">
                  {t(spec.hint)}
                </p>
              )}
              {bad && (
                <p id={`${field}-error`} className="mt-1 text-sm text-text">
                  <span aria-hidden="true" className="mr-1 text-accent-2">
                    !
                  </span>
                  {t(`errors.${field}`)}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Honeypot: hidden from people and screen readers, filled in by bots. */}
      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label htmlFor="website">{t("honeypot")}</label>
        <input
          id="website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={values.website}
          onChange={(e) => onChange("website", e.target.value)}
        />
      </div>

      <div className="mt-6">
        <label className="flex min-h-11 cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            name="consent"
            checked={values.consent}
            onChange={(e) => onChange("consent", e.target.checked)}
            aria-invalid={invalid.includes("consent") || undefined}
            aria-describedby={invalid.includes("consent") ? "consent-error" : undefined}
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
        {invalid.includes("consent") && (
          <p id="consent-error" className="mt-1 text-sm text-text">
            <span aria-hidden="true" className="mr-1 text-accent-2">
              !
            </span>
            {t("errors.consent")}
          </p>
        )}
      </div>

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
