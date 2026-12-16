"use client";
// Change time and Cancel for one gig (plan section 9.3). Both open a dialog;
// the server checks the new time against the calendars and other bookings and
// changes nothing on a clash.
import { DateTime } from "luxon";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import type { BookingView } from "@/lib/admin-view";
import { parseIsoDate, parseTimeOfDay, wallClockToUtc } from "@/lib/time";
import { formatConflict } from "./request-card";
import { alertText, btnDanger, btnPrimary, btnSecondary, input, label, sendJson } from "./ui";

type Conflict = { start: string; end: string };

export function GigActions({ view, zone }: { view: BookingView; zone: string }) {
  const t = useTranslations("Admin");
  const router = useRouter();
  const id = useId();
  const moveRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [message, setMessage] = useState("");
  const [clientRequested, setClientRequested] = useState(false);

  function open(dialog: HTMLDialogElement | null) {
    setError(null);
    setConflicts([]);
    dialog?.showModal();
  }

  function explain(status: number, body: Record<string, unknown>): string {
    if (status === 401) return t("common.signedOut");
    if (status === 503) return t("common.calendarUnavailable");
    if (status === 400) return t("gigs.errors.past");
    const code = String(body.error ?? "");
    if (code === "slot_taken") return t("gigs.errors.slot_taken", { code: String(body.clashCode ?? "?") });
    if (["calendar_conflict", "not_accepted", "not_active", "not_found"].includes(code)) {
      return t(`gigs.errors.${code}` as "gigs.errors.not_found");
    }
    return t("common.unknownError");
  }

  async function changeTime(form: HTMLFormElement) {
    const data = new FormData(form);
    const day = parseIsoDate(String(data.get("date") ?? ""));
    const time = String(data.get("start") ?? "");
    const hours = Number(data.get("hours"));
    if (!day || !/^\d{2}:\d{2}$/.test(time) || !(hours > 0)) return;
    const minutes = parseTimeOfDay(time);
    const start = wallClockToUtc({ ...day, hour: Math.floor(minutes / 60), minute: minutes % 60 }, zone);
    if (!start) return setError(t("gigs.errors.invalid_time"));
    if (start <= DateTime.utc()) return setError(t("gigs.errors.past"));

    setBusy(true);
    setError(null);
    setConflicts([]);
    const reply = await sendJson(`/api/admin/bookings/${view.id}/change-time`, "POST", { start: start.toISO(), hours });
    setBusy(false);
    if (reply.status === 200) {
      moveRef.current?.close();
      router.refresh();
      return;
    }
    if (reply.body.error === "calendar_conflict") setConflicts((reply.body.conflicts as Conflict[]) ?? []);
    setError(explain(reply.status, reply.body));
  }

  async function cancel() {
    setBusy(true);
    setError(null);
    const reply = await sendJson(`/api/admin/bookings/${view.id}/cancel`, "POST", { message: message.trim() || null, clientRequested });
    setBusy(false);
    if (reply.status === 200) {
      cancelRef.current?.close();
      router.refresh();
      return;
    }
    setError(explain(reply.status, reply.body));
  }

  const errorBlock = error && (
    <div role="alert" className={`mt-4 ${alertText}`} data-testid="gig-action-error">
      <p>{error}</p>
      {conflicts.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-text-secondary">
          {conflicts.map((c) => (
            <li key={`${c.start}-${c.end}`}>{formatConflict(c, zone)}</li>
          ))}
        </ul>
      )}
    </div>
  );
  const dialogClass = "m-auto w-[min(32rem,calc(100vw-2rem))] rounded-card border border-divider bg-surface p-6 text-text backdrop:bg-black/70";

  return (
    <div className="flex flex-wrap gap-2">
      {view.status === "accepted" && view.hours > 0 && (
        <button type="button" className={btnSecondary.replace("min-h-12", "min-h-11")} onClick={() => open(moveRef.current)}>
          {t("gigs.changeTime")}
        </button>
      )}
      <button type="button" className={btnDanger} onClick={() => open(cancelRef.current)}>
        {t("gigs.cancel")}
      </button>

      <dialog ref={moveRef} aria-labelledby={`${id}-move`} className={dialogClass}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void changeTime(e.currentTarget);
          }}
        >
          <h3 id={`${id}-move`} className="font-display text-xl">
            {t("gigs.changeTimeTitle", { code: view.code })}
          </h3>
          <p className="mt-2 text-sm text-text-secondary">
            {view.dateLabel}, {view.timeLabel}
          </p>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <label className={label}>
              {t("gigs.newDate")}
              <input name="date" type="date" required defaultValue={view.localDate} className={input} />
            </label>
            <label className={label}>
              {t("gigs.newStart")}
              <input name="start" type="time" required defaultValue={view.localStart} className={input} />
            </label>
            <label className={label}>
              {t("gigs.newLength")}
              <input name="hours" type="number" required min={0.25} max={24} step={0.25} defaultValue={view.hours} className={input} />
            </label>
          </div>
          <p className="mt-3 text-sm text-muted">{t("gigs.changeTimeHint")}</p>
          {errorBlock}
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" className={btnSecondary} onClick={() => moveRef.current?.close()} disabled={busy}>
              {t("common.back")}
            </button>
            <button type="submit" className={btnPrimary} disabled={busy}>
              {busy ? t("requests.working") : t("gigs.save")}
            </button>
          </div>
        </form>
      </dialog>

      <dialog ref={cancelRef} aria-labelledby={`${id}-cancel`} className={dialogClass}>
        <h3 id={`${id}-cancel`} className="font-display text-xl">
          {t("gigs.cancelTitle", { code: view.code })}
        </h3>
        <p className="mt-2 text-text-secondary">{t("gigs.cancelIntro")}</p>
        <label className={`${label} mt-4`}>
          {t("requests.message")}
          <textarea value={message} maxLength={1000} rows={3} onChange={(e) => setMessage(e.target.value)} className={input} />
        </label>
        <label className="mt-4 flex items-start gap-3">
          <input
            type="checkbox"
            checked={clientRequested}
            onChange={(e) => setClientRequested(e.target.checked)}
            className="mt-1 size-5 accent-accent"
            data-testid="client-requested"
          />
          <span>
            {t("gigs.clientRequested")}
            <span className="block text-sm text-muted">{t("gigs.clientRequestedHint")}</span>
          </span>
        </label>
        {errorBlock}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className={btnSecondary} onClick={() => cancelRef.current?.close()} disabled={busy}>
            {t("common.back")}
          </button>
          <button type="button" className={btnPrimary} onClick={() => void cancel()} disabled={busy}>
            {busy ? t("requests.working") : t("gigs.confirmCancel")}
          </button>
        </div>
      </dialog>
    </div>
  );
}
