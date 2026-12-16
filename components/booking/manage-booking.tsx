"use client";

// The manage page's actions (plan section 24): move the gig to another free
// time (the Book page's date and time panels with the length fixed) and
// cancel it, or withdraw a pending request. Every action sends the one-time
// token from the emailed link; the server checks everything again. After a
// successful action the link is used up, so the page then points to the
// status page.

import { DateTime } from "luxon";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { ClientViewJson } from "@/lib/client-changes-api";
import { formatSlotLabel } from "@/lib/time";
import { MonthCalendar, Panel, SlotList, StatusLine, useDateText, type LoadState, type Slot } from "./slot-panels";

type Loaded<T> = { key: string; data?: T; error?: string } | null;

const btnPrimary =
  "inline-flex min-h-12 items-center justify-center rounded-button bg-accent px-6 font-semibold text-bg hover:brightness-110 disabled:cursor-not-allowed disabled:bg-divider disabled:text-muted";
const btnSecondary =
  "inline-flex min-h-12 items-center justify-center rounded-button border border-divider px-6 text-text hover:border-muted disabled:opacity-60";
const btnDanger =
  "inline-flex min-h-12 items-center justify-center rounded-button border-2 border-accent-2 px-6 font-semibold text-text hover:bg-accent-2/10 disabled:opacity-60";

export function ManageBooking({
  code,
  token,
  locale,
  initial,
}: {
  code: string;
  token: string;
  locale: "mk" | "en";
  initial: ClientViewJson;
}) {
  const t = useTranslations("Manage");
  const b = useTranslations("Book");
  const s = useTranslations("Status");
  const { longDate, num } = useDateText();
  const [view, setView] = useState(initial);
  const [done, setDone] = useState<null | "moved" | "cancelled">(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const zone = view.timezone;
  const { options } = view;
  const statusHref = `/${locale}/booking/${code}`;
  const when = (start: string, end: string) => {
    const slot = { start: DateTime.fromISO(start), end: DateTime.fromISO(end) };
    return `${longDate(slot.start.setZone(zone).toISODate()!)}, ${formatSlotLabel(slot, zone)}`;
  };

  function explain(status: number, body: Record<string, unknown> | null): string {
    const code = typeof body?.error === "string" ? body.error : "";
    if (status === 429) return t("errors.rate_limited");
    if (["invalid_link", "too_late", "not_changeable", "slot_taken", "calendar_unavailable"].includes(code)) {
      return t(`errors.${code}` as "errors.generic");
    }
    if (status === 400) return t("errors.slot_taken");
    return t("errors.generic");
  }

  async function post(action: "cancel" | "reschedule", payload: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/bookings/${encodeURIComponent(code)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...payload }),
        cache: "no-store",
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      setBusy(false);
      if (res.ok && body) {
        setView(body as unknown as ClientViewJson);
        setDone(action === "cancel" ? "cancelled" : "moved");
        return { ok: true as const };
      }
      setError(explain(res.status, body));
      return { ok: false as const, error: typeof body?.error === "string" ? body.error : "" };
    } catch {
      setBusy(false);
      setError(t("errors.generic"));
      return { ok: false as const, error: "" };
    }
  }

  const booking = view.booking;
  const current = (
    <section aria-labelledby="current-heading" className="mt-8 max-w-2xl rounded-card border border-divider bg-surface p-6" data-testid="manage-ticket">
      <h2 id="current-heading" className="sr-only">
        {t("label")}
      </h2>
      <p className="font-mono text-lg tracking-widest">{booking.code}</p>
      <p className="mt-2 text-lg" data-testid="manage-current">
        {when(booking.start!, booking.end!)}
      </p>
      <p className="text-text-secondary">
        {booking.eventType} · {booking.venueName}
      </p>
    </section>
  );

  if (done) {
    return (
      <>
        {current}
        <p role="status" className="mt-6 max-w-2xl text-lg font-semibold" data-testid="manage-done">
          {done === "moved" ? t("moved") : s(booking.withdrawn ? "intro.withdrawn" : "intro.cancelledByClient")}
        </p>
        <a href={statusHref} className={`mt-6 ${btnPrimary}`}>
          {t("toStatus")}
        </a>
      </>
    );
  }

  const nothing = !options.canCancel && !options.canWithdraw && !options.canReschedule;

  return (
    <>
      {current}
      {options.lastChangeDate && options.canReschedule && (
        <p className="mt-4 max-w-2xl text-text-secondary" data-testid="manage-last-day">
          {t("lastDay", { date: longDate(options.lastChangeDate) })}
        </p>
      )}
      {options.canWithdraw && <p className="mt-4 max-w-2xl text-text-secondary">{t("pendingNote")}</p>}
      {nothing && (
        <p className="mt-6 max-w-2xl" data-testid="manage-nothing">
          {t("nothing")}
        </p>
      )}

      {error && (
        <p role="alert" className="mt-6 max-w-2xl border-l-4 border-accent-2 pl-3" data-testid="manage-error">
          {error}
        </p>
      )}

      {options.canReschedule && (
        <Reschedule
          code={code}
          token={token}
          view={view}
          busy={busy}
          onConfirm={(start) => post("reschedule", { start })}
          hoursText={b("hoursValue", { hours: num(Math.round(view.hours * 100) / 100) })}
        />
      )}

      {(options.canCancel || options.canWithdraw) && (
        <CancelSection withdraw={options.canWithdraw} busy={busy} onConfirm={(reason) => post("cancel", { reason: reason || null })} />
      )}

      <p className="mt-10">
        <a href={statusHref} className="font-semibold text-accent underline underline-offset-4 hover:no-underline">
          {t("toStatus")}
        </a>
      </p>
    </>
  );
}

function Reschedule({
  code,
  token,
  view,
  busy,
  onConfirm,
  hoursText,
}: {
  code: string;
  token: string;
  view: ClientViewJson;
  busy: boolean;
  onConfirm: (start: string) => Promise<{ ok: boolean; error?: string }>;
  hoursText: string;
}) {
  const t = useTranslations("Manage");
  const b = useTranslations("Book");
  const { longDate } = useDateText();
  const firstMonth = view.earliestDate.slice(0, 7);
  const lastMonth = view.lastDate.slice(0, 7);
  // Open at the gig's own month: a gig is usually moved to a date nearby.
  const gigMonth = DateTime.fromISO(view.booking.start!).setZone(view.timezone).toFormat("yyyy-MM");
  const [month, setMonth] = useState(gigMonth < firstMonth ? firstMonth : gigMonth > lastMonth ? lastMonth : gigMonth);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedStart, setSelectedStart] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const timeRef = useRef<HTMLHeadingElement>(null);

  const base = `/api/bookings/${encodeURIComponent(code)}/reschedule-availability`;

  const monthKey = `${month}|${reload}`;
  const [monthResult, setMonthResult] = useState<Loaded<Record<string, boolean>>>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const q = new URLSearchParams({ token, month });
    fetch(`${base}?${q}`, { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { dates: Record<string, boolean> };
        setMonthResult({ key: monthKey, data: body.dates });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setMonthResult({ key: monthKey, error: "load" });
      });
    return () => ctrl.abort();
  }, [base, token, month, monthKey]);
  const monthState: LoadState = monthResult?.key !== monthKey ? "loading" : monthResult.error ? "error" : "ready";

  const slotsKey = selectedDate ? `${selectedDate}|${reload}` : null;
  const [slotsResult, setSlotsResult] = useState<Loaded<Slot[]>>(null);
  useEffect(() => {
    if (!slotsKey || !selectedDate) return;
    const ctrl = new AbortController();
    const q = new URLSearchParams({ token, date: selectedDate });
    fetch(`${base}?${q}`, { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { slots: Slot[] };
        setSlotsResult({ key: slotsKey, data: body.slots });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setSlotsResult({ key: slotsKey, error: "load" });
      });
    return () => ctrl.abort();
  }, [base, token, selectedDate, slotsKey]);
  const slotsState: "noDate" | LoadState = !slotsKey ? "noDate" : slotsResult?.key !== slotsKey ? "loading" : slotsResult.error ? "error" : "ready";
  const slots = slotsState === "ready" ? (slotsResult?.data ?? []) : [];
  const selectedSlot = slots.find((s) => s.start === selectedStart) ?? null;

  async function confirm() {
    if (!selectedSlot) return;
    const result = await onConfirm(selectedSlot.start);
    if (!result.ok && result.error === "slot_taken") {
      setSelectedStart(null);
      setReload((r) => r + 1);
    }
  }

  return (
    <section aria-labelledby="reschedule-heading" className="mt-10" data-testid="reschedule">
      <h2 id="reschedule-heading" className="font-display text-2xl sm:text-3xl">
        {t("rescheduleHeading")}
      </h2>
      <p className="mt-2 max-w-2xl text-text-secondary">{t("rescheduleIntro", { hours: hoursText, date: longDate(view.earliestDate) })}</p>
      <div className="mt-6 grid gap-4 lg:grid-cols-[1.25fr_1fr]">
        <Panel number={1} title={t("datePanel")}>
          <MonthCalendar
            month={month}
            onMonth={setMonth}
            firstMonth={firstMonth}
            lastMonth={lastMonth}
            state={monthState}
            freeDates={monthState === "ready" ? (monthResult?.data ?? {}) : {}}
            selectedDate={selectedDate}
            onChoose={(date) => {
              setSelectedDate(date);
              setSelectedStart(null);
              timeRef.current?.scrollIntoView({ block: "nearest" });
            }}
          />
        </Panel>
        <Panel number={2} title={t("timePanel")} headingRef={timeRef}>
          {selectedDate && <p className="font-display text-lg first-letter:uppercase">{longDate(selectedDate)}</p>}
          <StatusLine state={slotsState} messages={{ noDate: b("chooseDateFirst"), loading: b("loadingTimes"), error: b("loadError") }} />
          {slotsState === "ready" && slots.length === 0 && <p className="mt-3 text-sm text-text-secondary">{b("noTimes")}</p>}
          <SlotList slots={slots} selectedStart={selectedStart} onChoose={setSelectedStart} />
          <p className="mt-4 text-sm text-text-secondary">{b("buffersNote")}</p>
        </Panel>
      </div>
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-text-secondary" aria-live="polite" data-testid="reschedule-summary">
          {selectedDate && selectedSlot ? `${t("newTime")}: ${longDate(selectedDate)} · ${selectedSlot.label}` : t("chooseTime")}
        </p>
        <button type="button" className={btnPrimary} disabled={!selectedSlot || busy} onClick={() => void confirm()} data-testid="reschedule-confirm">
          {busy ? t("working") : t("confirmMove")}
        </button>
      </div>
    </section>
  );
}

function CancelSection({
  withdraw,
  busy,
  onConfirm,
}: {
  withdraw: boolean;
  busy: boolean;
  onConfirm: (reason: string) => Promise<{ ok: boolean }>;
}) {
  const t = useTranslations("Manage");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");

  async function confirm() {
    await onConfirm(reason.trim());
    dialogRef.current?.close();
  }

  return (
    <section aria-labelledby="cancel-heading" className="mt-12 max-w-2xl" data-testid="cancel-section">
      <h2 id="cancel-heading" className="font-display text-2xl sm:text-3xl">
        {withdraw ? t("withdrawHeading") : t("cancelHeading")}
      </h2>
      <p className="mt-2 text-text-secondary">{t("cancelIntro")}</p>
      <label className="mt-4 block text-sm text-text-secondary">
        {t("reason")}
        <textarea
          value={reason}
          maxLength={500}
          rows={3}
          onChange={(e) => setReason(e.target.value)}
          className="mt-1 block w-full rounded-button border border-divider bg-bg px-3 py-2 text-text"
          data-testid="cancel-reason"
        />
      </label>
      <p className="mt-1 text-sm text-muted">{t("reasonHint")}</p>
      <button type="button" className={`mt-4 ${btnDanger}`} disabled={busy} onClick={() => dialogRef.current?.showModal()} data-testid="cancel-open">
        {withdraw ? t("withdrawButton") : t("cancelButton")}
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby="cancel-confirm-title"
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-card border border-divider bg-surface p-6 text-text backdrop:bg-black/70"
      >
        <h3 id="cancel-confirm-title" className="font-display text-xl">
          {withdraw ? t("confirmWithdrawTitle") : t("confirmCancelTitle")}
        </h3>
        <p className="mt-2 text-text-secondary">{t("cancelIntro")}</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className={btnSecondary} onClick={() => dialogRef.current?.close()} disabled={busy}>
            {t("keep")}
          </button>
          <button type="button" className={btnDanger} onClick={() => void confirm()} disabled={busy} data-testid="cancel-confirm">
            {busy ? t("working") : withdraw ? t("confirmWithdraw") : t("confirmCancel")}
          </button>
        </div>
      </dialog>
    </section>
  );
}
