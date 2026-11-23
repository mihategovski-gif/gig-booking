"use client";

// Booking wizard (plan section 9.2): acts and length, date, start time, a
// summary bar, then the details form. Free dates and times come from
// GET /api/availability; the request goes to POST /api/bookings. The link
// under the calendar opens the "ask anyway" enquiry form (section 23) with the
// acts and length chosen so far.

import { DateTime } from "luxon";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { z } from "zod";
import { bookingRequestSchema, invalidDetailFields, type DetailField } from "@/lib/booking-request";
import { addMonths, monthGrid, type PublicBookingConfig } from "@/lib/booking-wizard";
import { DetailsForm, emptyDetails, type DetailsValues } from "./details-form";
import { EnquiryForm } from "./enquiry-form";

type Locale = "mk" | "en";

interface Slot {
  start: string;
  end: string;
  label: string;
}

type Loaded<T> = { key: string; data?: T; error?: boolean } | null;

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Only follow status links that look like our own status page. */
function statusPath(body: { code?: unknown; statusUrl?: unknown }, locale: Locale): string | null {
  if (typeof body.statusUrl === "string" && /^\/(mk|en)\/booking\/[A-Za-z0-9]{6,32}$/.test(body.statusUrl)) {
    return body.statusUrl;
  }
  if (typeof body.code === "string" && /^[A-Za-z0-9]{6,32}$/.test(body.code)) return `/${locale}/booking/${body.code}`;
  return null;
}

export function BookingWizard({
  config,
  locale,
  initialActs,
}: {
  config: PublicBookingConfig;
  locale: Locale;
  initialActs: string[];
}) {
  const t = useTranslations("Book");
  const router = useRouter();

  const [acts, setActs] = useState<string[]>(initialActs);
  const [hours, setHours] = useState(config.defaultHours);
  const firstMonth = config.firstDate.slice(0, 7);
  const lastMonth = config.lastDate.slice(0, 7);
  const [month, setMonth] = useState(firstMonth);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedStart, setSelectedStart] = useState<string | null>(null);
  // Bumped to read availability again after "slot taken".
  const [reload, setReload] = useState(0);
  const [step, setStep] = useState<"choose" | "details" | "enquiry">("choose");
  const [notice, setNotice] = useState<string | null>(null);

  const [details, setDetails] = useState<DetailsValues>(emptyDetails);
  const [invalid, setInvalid] = useState<DetailField[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const timePanelRef = useRef<HTMLHeadingElement>(null);
  const detailsHeadingRef = useRef<HTMLHeadingElement>(null);

  const actsParam = acts.join(",");
  const hoursParam = String(hours);

  // --- month availability -------------------------------------------------
  const monthKey = acts.length > 0 ? `${month}|${hoursParam}|${actsParam}|${reload}` : null;
  const [monthResult, setMonthResult] = useState<Loaded<Record<string, boolean>>>(null);
  useEffect(() => {
    if (!monthKey) return;
    const ctrl = new AbortController();
    const q = new URLSearchParams({ month, hours: hoursParam, acts: actsParam });
    getJson<{ dates: Record<string, boolean> }>(`/api/availability?${q}`, ctrl.signal)
      .then((body) => setMonthResult({ key: monthKey, data: body.dates }))
      .catch(() => {
        if (!ctrl.signal.aborted) setMonthResult({ key: monthKey, error: true });
      });
    return () => ctrl.abort();
  }, [monthKey, month, hoursParam, actsParam]);

  const monthState: "noActs" | "loading" | "error" | "ready" = !monthKey
    ? "noActs"
    : monthResult?.key !== monthKey
      ? "loading"
      : monthResult.error
        ? "error"
        : "ready";
  const freeDates = monthState === "ready" ? (monthResult?.data ?? {}) : {};

  // --- slots for the chosen date --------------------------------------------
  const slotsKey = acts.length > 0 && selectedDate ? `${selectedDate}|${hoursParam}|${actsParam}|${reload}` : null;
  const [slotsResult, setSlotsResult] = useState<Loaded<Slot[]>>(null);
  useEffect(() => {
    if (!slotsKey || !selectedDate) return;
    const ctrl = new AbortController();
    const q = new URLSearchParams({ date: selectedDate, hours: hoursParam, acts: actsParam });
    getJson<{ slots: Slot[] }>(`/api/availability?${q}`, ctrl.signal)
      .then((body) => setSlotsResult({ key: slotsKey, data: body.slots }))
      .catch(() => {
        if (!ctrl.signal.aborted) setSlotsResult({ key: slotsKey, error: true });
      });
    return () => ctrl.abort();
  }, [slotsKey, selectedDate, hoursParam, actsParam]);

  const slotsState: "noDate" | "loading" | "error" | "ready" = !slotsKey
    ? "noDate"
    : slotsResult?.key !== slotsKey
      ? "loading"
      : slotsResult.error
        ? "error"
        : "ready";
  const slots = slotsState === "ready" ? (slotsResult?.data ?? []) : [];
  // A chosen time that is no longer offered simply stops being chosen.
  const selectedSlot = slots.find((s) => s.start === selectedStart) ?? null;
  const complete = acts.length > 0 && selectedDate !== null && selectedSlot !== null;

  useEffect(() => {
    if (notice) timePanelRef.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (step === "details") detailsHeadingRef.current?.focus();
  }, [step]);

  // --- formatting -------------------------------------------------------------
  // Names come from the message files, not the browser, so server and browser agree.
  const c = useTranslations("Calendar");
  const num = (n: number) => String(n).replace(".", c("decimalSeparator"));
  const hoursText = (h: number) => t("hoursValue", { hours: num(h) });
  const longDate = (iso: string) => {
    const d = DateTime.fromISO(iso, { zone: "utc" });
    return c("dateLong", { weekday: c(`weekdaysLong.${d.weekday}`), day: d.day, month: c(`months.${d.month}`), year: d.year });
  };
  const monthTitle = (m: string) => c("monthYear", { month: c(`months.${Number(m.slice(5))}`), year: m.slice(0, 4) });
  const actNames = config.acts.filter((a) => acts.includes(a.id)).map((a) => a.name);

  const summaryParts: string[] = [];
  if (actNames.length > 0) summaryParts.push(actNames.join(" + "), hoursText(hours));
  if (selectedDate) summaryParts.push(longDate(selectedDate));
  if (selectedSlot) summaryParts.push(selectedSlot.label);
  const summary = summaryParts.length > 0 ? summaryParts.join(" · ") : t("summaryEmpty");

  // --- handlers ---------------------------------------------------------------
  function toggleAct(id: string) {
    setActs((current) =>
      config.acts.map((a) => a.id).filter((a) => (a === id ? !current.includes(a) : current.includes(a))),
    );
    setSelectedStart(null);
    setNotice(null);
  }

  function changeHours(delta: number) {
    const i = config.hourOptions.indexOf(hours) + delta;
    if (i < 0 || i >= config.hourOptions.length) return;
    setHours(config.hourOptions[i]);
    setSelectedStart(null);
    setNotice(null);
  }

  function chooseDate(date: string) {
    setSelectedDate(date);
    setSelectedStart(null);
    setNotice(null);
    timePanelRef.current?.scrollIntoView({ block: "nearest" });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending || !selectedSlot) return;
    setFormError(null);

    const guests = details.guests.trim();
    const parsed = bookingRequestSchema.safeParse({
      acts,
      hours,
      start: selectedSlot.start,
      clientName: details.clientName,
      email: details.email,
      phone: details.phone,
      eventType: details.eventType,
      venueName: details.venueName,
      venueAddress: details.venueAddress,
      guests: guests === "" ? null : Number(guests),
      notes: details.notes.trim() === "" ? undefined : details.notes,
      locale,
      consent: details.consent,
      website: details.website,
    });
    if (!parsed.success) {
      const fields = invalidDetailFields(z.flattenError(parsed.error).fieldErrors);
      setInvalid(fields);
      setFormError(fields.length > 0 ? t("errors.summary") : t("errors.generic"));
      return;
    }
    setInvalid([]);
    setSending(true);

    try {
      const res = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;

      if (res.status === 201 && body) {
        const path = statusPath(body, locale);
        if (path) {
          router.push(path); // keep the button disabled while the status page loads
          return;
        }
      }
      if (res.status === 409) {
        setStep("choose");
        setSelectedStart(null);
        setReload((r) => r + 1);
        setNotice(t("slotTaken"));
      } else if (res.status === 400 && body && typeof body.fieldErrors === "object" && body.fieldErrors) {
        const fields = invalidDetailFields(body.fieldErrors as Record<string, unknown>);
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

  // --- enquiry ("ask anyway") -----------------------------------------------------
  if (step === "enquiry") {
    return (
      <EnquiryForm
        config={config}
        locale={locale}
        initial={{ acts, hours, date: selectedDate }}
        onBack={() => setStep("choose")}
      />
    );
  }

  // --- details step -------------------------------------------------------------
  if (step === "details" && selectedSlot && selectedDate) {
    return (
      <div className="mt-8 pb-16">
        <section className="rounded-card border border-divider bg-surface p-5">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-text-secondary">{t("yourBooking")}</p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
            <p className="text-lg" data-testid="booking-summary">
              {summary}
            </p>
            <button
              type="button"
              onClick={() => setStep("choose")}
              disabled={sending}
              className="min-h-11 rounded-button border border-divider px-4 text-text-secondary hover:text-text disabled:opacity-50"
            >
              {t("change")}
            </button>
          </div>
        </section>

        <h2 ref={detailsHeadingRef} tabIndex={-1} className="mt-10 font-display text-2xl sm:text-3xl">
          {t("detailsHeading")}
        </h2>
        <DetailsForm
          locale={locale}
          values={details}
          onChange={(field, value) => {
            setDetails((d) => ({ ...d, [field]: value }));
            setInvalid((list) => list.filter((f) => f !== field));
          }}
          invalid={invalid}
          formError={formError}
          sending={sending}
          onSubmit={submit}
        />
      </div>
    );
  }

  // --- choose step ----------------------------------------------------------------
  const hourIndex = config.hourOptions.indexOf(hours);
  const weekdays = [1, 2, 3, 4, 5, 6, 7];

  return (
    <div className="mt-8">
      <div className="grid gap-4 lg:grid-cols-[1fr_1.25fr_1fr]">
        {/* Panel 1: acts and length */}
        <Panel number={1} title={t("actsPanel")}>
          <p id="acts-hint" className="text-sm text-text-secondary">
            {t("actsHint")}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-3" role="group" aria-describedby="acts-hint">
            {config.acts.map((act) => {
              const on = acts.includes(act.id);
              return (
                <button
                  key={act.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleAct(act.id)}
                  className={`relative flex min-h-24 flex-col items-center justify-center gap-2 rounded-card border-2 p-3 font-semibold ${
                    on ? "border-accent bg-accent/10 text-text" : "border-divider text-text-secondary hover:border-muted"
                  }`}
                >
                  <ActIcon id={act.id} />
                  <span>{act.name}</span>
                  <span
                    aria-hidden="true"
                    className={`absolute right-2 top-2 flex size-6 items-center justify-center rounded-full border-2 text-xs ${
                      on ? "border-accent bg-accent text-bg" : "border-divider"
                    }`}
                  >
                    {on ? "✓" : ""}
                  </span>
                  {on && <span className="sr-only">({t("selected")})</span>}
                </button>
              );
            })}
          </div>

          <div className="mt-6">
            <p id="length-label" className="text-sm font-semibold">
              {t("length")}
            </p>
            <div className="mt-2 flex items-center gap-3" role="group" aria-labelledby="length-label">
              <button
                type="button"
                onClick={() => changeHours(-1)}
                disabled={hourIndex <= 0}
                aria-label={t("shorter")}
                className="flex size-12 items-center justify-center rounded-button border border-divider text-2xl hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
              >
                −
              </button>
              <output aria-live="polite" className="min-w-20 text-center font-display text-2xl" data-testid="hours">
                {hoursText(hours)}
              </output>
              <button
                type="button"
                onClick={() => changeHours(1)}
                disabled={hourIndex >= config.hourOptions.length - 1}
                aria-label={t("longer")}
                className="flex size-12 items-center justify-center rounded-button border border-divider text-2xl hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
              >
                +
              </button>
            </div>
            <p className="mt-2 text-sm text-text-secondary">
              {t("hoursRange", {
                min: num(config.hourOptions[0]),
                max: num(config.hourOptions[config.hourOptions.length - 1]),
              })}
            </p>
          </div>
        </Panel>

        {/* Panel 2: date */}
        <Panel number={2} title={t("datePanel")}>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setMonth(addMonths(month, -1))}
              disabled={month <= firstMonth}
              aria-label={t("previousMonth")}
              className="flex size-11 items-center justify-center rounded-button border border-divider hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              ‹
            </button>
            <p className="font-display text-lg capitalize" aria-live="polite" id="month-title">
              {monthTitle(month)}
            </p>
            <button
              type="button"
              onClick={() => setMonth(addMonths(month, 1))}
              disabled={month >= lastMonth}
              aria-label={t("nextMonth")}
              className="flex size-11 items-center justify-center rounded-button border border-divider hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              ›
            </button>
          </div>

          <StatusLine state={monthState} messages={{ noActs: t("chooseActFirst"), loading: t("loadingDates"), error: t("loadError") }} />

          <table
            className="mt-3 w-full table-fixed border-separate border-spacing-1 text-center"
            aria-labelledby="month-title"
            aria-busy={monthState === "loading"}
            data-testid="month-calendar"
            data-state={monthState}
          >
            <thead>
              <tr>
                {weekdays.map((wd) => (
                  <th key={wd} scope="col" className="pb-1 text-xs font-semibold uppercase text-text-secondary">
                    <abbr title={c(`weekdaysLong.${wd}`)} className="no-underline">
                      {c(`weekdaysShort.${wd}`)}
                    </abbr>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {monthGrid(month).map((week, wi) => (
                <tr key={wi}>
                  {week.map((date, di) => {
                    if (!date) return <td key={di} />;
                    const label = longDate(date);
                    const dayNumber = Number(date.slice(8));
                    if (freeDates[date]) {
                      const chosen = date === selectedDate;
                      return (
                        <td key={date}>
                          <button
                            type="button"
                            data-date={date}
                            aria-pressed={chosen}
                            aria-label={`${label}, ${t("free")}`}
                            onClick={() => chooseDate(date)}
                            className={`flex h-11 w-full items-center justify-center rounded-button border-2 font-semibold ${
                              chosen ? "border-accent bg-accent text-bg" : "border-accent text-text hover:bg-accent/15"
                            }`}
                          >
                            {dayNumber}
                          </button>
                        </td>
                      );
                    }
                    const unavailable = monthState === "ready";
                    return (
                      <td key={date}>
                        <span
                          data-date={date}
                          className={`flex h-11 items-center justify-center text-muted ${unavailable ? "line-through" : ""}`}
                        >
                          <span aria-hidden="true">{dayNumber}</span>
                          <span className="sr-only">
                            {label}
                            {unavailable ? `, ${t("notAvailable")}` : ""}
                          </span>
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {monthState === "ready" && (
            <p className="mt-2 text-sm text-text-secondary">
              {Object.values(freeDates).some(Boolean) ? t("freeDatesLegend") : t("noDatesThisMonth")}
            </p>
          )}
          {/* Also shown while availability cannot be loaded (section 9.2). */}
          <button
            type="button"
            onClick={() => setStep("enquiry")}
            className="mt-3 min-h-11 text-left font-semibold text-accent underline underline-offset-4 hover:no-underline"
            data-testid="ask-anyway"
          >
            {t("askAnyway")}
          </button>
        </Panel>

        {/* Panel 3: start time */}
        <Panel number={3} title={t("timePanel")} headingRef={timePanelRef}>
          {notice && (
            <p role="alert" className="mb-3 rounded-button border border-accent-2 p-3 text-sm">
              {notice}
            </p>
          )}
          {selectedDate && (
            <p className="font-display text-lg first-letter:uppercase">
              {longDate(selectedDate)}
            </p>
          )}
          <StatusLine
            state={slotsState}
            messages={{ noDate: t("chooseDateFirst"), loading: t("loadingTimes"), error: t("loadError") }}
          />
          {slotsState === "ready" && slots.length === 0 && (
            <p className="mt-3 text-sm text-text-secondary">{t("noTimes")}</p>
          )}
          {slots.length > 0 && (
            <ul className="mt-3 grid grid-cols-2 gap-2" data-testid="slots">
              {slots.map((slot) => {
                const chosen = slot.start === selectedStart;
                return (
                  <li key={slot.start}>
                    <button
                      type="button"
                      aria-pressed={chosen}
                      data-start={slot.start}
                      onClick={() => {
                        setSelectedStart(slot.start);
                        setNotice(null);
                      }}
                      className={`min-h-12 w-full rounded-button border-2 px-2 font-semibold tabular-nums ${
                        chosen ? "border-accent bg-accent text-bg" : "border-accent text-text hover:bg-accent/15"
                      }`}
                    >
                      {slot.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-4 text-sm text-text-secondary">{t("buffersNote")}</p>
        </Panel>
      </div>

      {/* Summary bar */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-divider bg-bg/95 px-4 py-3 backdrop-blur-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-text-secondary" aria-live="polite" data-testid="selection-summary">
            {summary}
          </p>
          <button
            type="button"
            disabled={!complete}
            onClick={() => setStep("details")}
            className="min-h-12 shrink-0 rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110 disabled:cursor-not-allowed disabled:bg-divider disabled:text-muted"
          >
            {t("continue")}
          </button>
        </div>
      </div>
    </div>
  );
}

function Panel({
  number,
  title,
  headingRef,
  children,
}: {
  number: number;
  title: string;
  headingRef?: React.Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  return (
    <section className="rounded-card border border-divider bg-surface p-5">
      <h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="mb-4 flex items-baseline gap-3">
        <span aria-hidden="true" className="font-display text-2xl text-accent">
          {number}
        </span>
        <span className="text-xs font-semibold uppercase tracking-[0.2em]">{title}</span>
      </h2>
      {children}
    </section>
  );
}

function StatusLine<S extends string>({ state, messages }: { state: S; messages: Partial<Record<S, string>> }) {
  const message = messages[state];
  if (!message) return null;
  const isError = state === "error";
  return (
    <p role={isError ? "alert" : "status"} className={`mt-3 text-sm ${isError ? "text-text" : "text-text-secondary"}`}>
      {message}
    </p>
  );
}

function ActIcon({ id }: { id: string }) {
  if (id === "dj") {
    // Headphones, in the secondary accent (plan section 15).
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-8 text-accent-2" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 15v-3a8 8 0 0 1 16 0v3" />
        <rect x="3" y="14" width="4" height="6" rx="1.5" />
        <rect x="17" y="14" width="4" height="6" rx="1.5" />
      </svg>
    );
  }
  if (id === "piano") {
    return (
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-8 text-accent" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="3" y="5" width="18" height="14" rx="1.5" />
        <path d="M8 19v-6M12 19v-6M16 19v-6" />
        <path d="M8 5v7M12 5v7M16 5v7" strokeWidth="2.6" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-8 text-accent" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="12" cy="12" r="8" />
    </svg>
  );
}
