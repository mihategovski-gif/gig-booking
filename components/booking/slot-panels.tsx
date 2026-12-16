"use client";

// The date and time panels of the Book page (plan section 9.2), shared with
// the manage page's reschedule (section 24): a numbered panel, a status line,
// the month calendar with free dates, and the list of free start times. The
// texts come from the "Book" messages.

import { DateTime } from "luxon";
import { useTranslations } from "next-intl";
import type { ReactNode, Ref } from "react";
import { addMonths, monthGrid } from "@/lib/booking-wizard";

export interface Slot {
  start: string;
  end: string;
  label: string;
}

export type LoadState = "loading" | "error" | "ready";

/** Dates and months in the visitor's language, from the message files (server and browser agree). */
export function useDateText() {
  const c = useTranslations("Calendar");
  const longDate = (iso: string) => {
    const d = DateTime.fromISO(iso, { zone: "utc" });
    return c("dateLong", { weekday: c(`weekdaysLong.${d.weekday}`), day: d.day, month: c(`months.${d.month}`), year: d.year });
  };
  const monthTitle = (m: string) => c("monthYear", { month: c(`months.${Number(m.slice(5))}`), year: m.slice(0, 4) });
  const num = (n: number) => String(n).replace(".", c("decimalSeparator"));
  return { longDate, monthTitle, num, c };
}

export function Panel({
  number,
  title,
  headingRef,
  children,
}: {
  number: number;
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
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

export function StatusLine<S extends string>({ state, messages }: { state: S; messages: Partial<Record<S, string>> }) {
  const message = messages[state];
  if (!message) return null;
  const isError = state === "error";
  return (
    <p role={isError ? "alert" : "status"} className={`mt-3 text-sm ${isError ? "text-text" : "text-text-secondary"}`}>
      {message}
    </p>
  );
}

/** Month navigation, the calendar (free dates are buttons) and the legend. */
export function MonthCalendar({
  month,
  onMonth,
  firstMonth,
  lastMonth,
  state,
  freeDates,
  selectedDate,
  onChoose,
}: {
  month: string;
  onMonth: (month: string) => void;
  firstMonth: string;
  lastMonth: string;
  state: LoadState;
  freeDates: Record<string, boolean>;
  selectedDate: string | null;
  onChoose: (date: string) => void;
}) {
  const t = useTranslations("Book");
  const { longDate, monthTitle, c } = useDateText();
  const weekdays = [1, 2, 3, 4, 5, 6, 7];

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onMonth(addMonths(month, -1))}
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
          onClick={() => onMonth(addMonths(month, 1))}
          disabled={month >= lastMonth}
          aria-label={t("nextMonth")}
          className="flex size-11 items-center justify-center rounded-button border border-divider hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
        >
          ›
        </button>
      </div>

      <StatusLine state={state} messages={{ loading: t("loadingDates"), error: t("loadError") }} />

      <table
        className="mt-3 w-full table-fixed border-separate border-spacing-1 text-center"
        aria-labelledby="month-title"
        aria-busy={state === "loading"}
        data-testid="month-calendar"
        data-state={state}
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
                        onClick={() => onChoose(date)}
                        className={`flex h-11 w-full items-center justify-center rounded-button border-2 font-semibold ${
                          chosen ? "border-accent bg-accent text-bg" : "border-accent text-text hover:bg-accent/15"
                        }`}
                      >
                        {dayNumber}
                      </button>
                    </td>
                  );
                }
                const unavailable = state === "ready";
                return (
                  <td key={date}>
                    <span data-date={date} className={`flex h-11 items-center justify-center text-muted ${unavailable ? "line-through" : ""}`}>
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
      {state === "ready" && (
        <p className="mt-2 text-sm text-text-secondary">
          {Object.values(freeDates).some(Boolean) ? t("freeDatesLegend") : t("noDatesThisMonth")}
        </p>
      )}
    </>
  );
}

/** Free start times for the chosen date, as toggle buttons. */
export function SlotList({ slots, selectedStart, onChoose }: { slots: Slot[]; selectedStart: string | null; onChoose: (start: string) => void }) {
  if (slots.length === 0) return null;
  return (
    <ul className="mt-3 grid grid-cols-2 gap-2" data-testid="slots">
      {slots.map((slot) => {
        const chosen = slot.start === selectedStart;
        return (
          <li key={slot.start}>
            <button
              type="button"
              aria-pressed={chosen}
              data-start={slot.start}
              onClick={() => onChoose(slot.start)}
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
  );
}
