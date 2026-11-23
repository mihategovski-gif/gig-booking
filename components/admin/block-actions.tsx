"use client";
// Add, edit and delete a blocked period (plan section 20). Dates and times are
// local to the artist's timezone. A block may overlap bookings: it is saved
// anyway and the page lists those bookings (edge case 15).
import { DateTime } from "luxon";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { blockRange } from "@/lib/blocks";
import { parseIsoDate, parseTimeOfDay, wallClockToUtc } from "@/lib/time";
import { alertText, btnDanger, btnPrimary, btnSecondary, input, label, sendJson } from "./ui";

export interface BlockFormValues {
  fromDate: string;
  toDate: string;
  wholeDays: boolean;
  startTime: string;
  endTime: string;
  note: string;
}

const dialogClass =
  "m-auto max-h-[calc(100vh-2rem)] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-card border border-divider bg-surface p-6 text-text backdrop:bg-black/70";

/** "Add block" (no `blockId`) or "Edit" for one block. */
export function BlockEditor({ blockId, initial, zone }: { blockId?: string; initial: BlockFormValues; zone: string }) {
  const t = useTranslations("Admin.blocks");
  const tc = useTranslations("Admin.common");
  const router = useRouter();
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState<BlockFormValues>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = (patch: Partial<BlockFormValues>) => setForm((f) => ({ ...f, ...patch }));

  function open() {
    setForm(initial);
    setError(null);
    setSaved(false);
    dialogRef.current?.showModal();
  }

  /** The same checks the server makes, in the artist's words. */
  function check(): string | null {
    if (!parseIsoDate(form.fromDate) || !parseIsoDate(form.toDate)) return t("errors.invalid");
    if (form.toDate < form.fromDate) return t("errors.order");
    if (!form.wholeDays) {
      if (!/^\d{2}:\d{2}$/.test(form.startTime) || !/^\d{2}:\d{2}$/.test(form.endTime)) return t("errors.invalid");
      const at = (date: string, time: string) => {
        const m = parseTimeOfDay(time);
        return wallClockToUtc({ ...parseIsoDate(date)!, hour: Math.floor(m / 60), minute: m % 60 }, zone);
      };
      const s = at(form.fromDate, form.startTime);
      const e = at(form.toDate, form.endTime);
      if (!s || !e) return t("errors.invalid_time");
      if (e <= s) return t("errors.order");
    }
    const range = blockRange(form, zone);
    if (!range.ok) return t("errors.invalid");
    if (range.range.end <= DateTime.utc()) return t("errors.ended");
    return null;
  }

  async function save() {
    const problem = check();
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    const body = {
      fromDate: form.fromDate,
      toDate: form.toDate,
      wholeDays: form.wholeDays,
      startTime: form.wholeDays ? null : form.startTime,
      endTime: form.wholeDays ? null : form.endTime,
      note: form.note.trim() || null,
    };
    const reply = await sendJson(blockId ? `/api/admin/blocks/${blockId}` : "/api/admin/blocks", blockId ? "PUT" : "POST", body);
    setBusy(false);
    if (reply.status === 200 || reply.status === 201) {
      dialogRef.current?.close();
      setSaved(true);
      router.refresh();
      return;
    }
    if (reply.status === 401) return setError(tc("signedOut"));
    if (reply.status === 404) return setError(t("errors.not_found"));
    if (reply.status === 400) return setError(t("errors.invalid"));
    setError(tc("unknownError"));
  }

  return (
    <div>
      <button type="button" className={blockId ? btnSecondary.replace("min-h-12", "min-h-11") : btnPrimary} onClick={open}>
        {blockId ? t("edit") : t("add")}
      </button>
      {saved && (
        <p role="status" className="mt-2 text-text">
          {t("saved")}
        </p>
      )}
      <dialog ref={dialogRef} aria-labelledby={`${id}-title`} className={dialogClass}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h2 id={`${id}-title`} className="font-display text-2xl">
            {blockId ? t("editTitle") : t("addTitle")}
          </h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className={label}>
              {t("fromDate")}
              <input
                type="date"
                required
                value={form.fromDate}
                onChange={(e) => set({ fromDate: e.target.value, toDate: form.toDate < e.target.value ? e.target.value : form.toDate })}
                className={input}
              />
            </label>
            <label className={label}>
              {t("toDate")}
              <input type="date" required min={form.fromDate} value={form.toDate} onChange={(e) => set({ toDate: e.target.value })} className={input} />
            </label>
          </div>
          <label className="mt-4 flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              className="size-5 accent-accent"
              checked={form.wholeDays}
              aria-describedby={`${id}-whole`}
              onChange={(e) => set({ wholeDays: e.target.checked })}
            />
            {t("wholeDays")}
          </label>
          <p id={`${id}-whole`} className="text-sm text-muted">
            {t("wholeDaysHint")}
          </p>
          {!form.wholeDays && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className={label}>
                {t("startTime")}
                <input type="time" required value={form.startTime} onChange={(e) => set({ startTime: e.target.value })} className={input} />
              </label>
              <label className={label}>
                {t("endTime")}
                <input type="time" required value={form.endTime} onChange={(e) => set({ endTime: e.target.value })} className={input} />
              </label>
            </div>
          )}
          <label className={`${label} mt-4`}>
            {t("note")}
            <input value={form.note} maxLength={200} onChange={(e) => set({ note: e.target.value })} className={input} />
          </label>
          {error && (
            <p role="alert" className={`mt-4 ${alertText}`}>
              {error}
            </p>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" className={btnSecondary} onClick={() => dialogRef.current?.close()} disabled={busy}>
              {tc("back")}
            </button>
            <button type="submit" className={btnPrimary} disabled={busy}>
              {busy ? tc("loading") : t("save")}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}

export function DeleteBlock({ blockId, summary }: { blockId: string; summary: string }) {
  const t = useTranslations("Admin.blocks");
  const tc = useTranslations("Admin.common");
  const router = useRouter();
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    const reply = await sendJson(`/api/admin/blocks/${blockId}`, "DELETE", {});
    setBusy(false);
    if (reply.status === 200 || reply.status === 404) {
      dialogRef.current?.close();
      router.refresh();
      return;
    }
    setError(reply.status === 401 ? tc("signedOut") : tc("unknownError"));
  }

  return (
    <div>
      <button
        type="button"
        className={btnDanger}
        onClick={() => {
          setError(null);
          dialogRef.current?.showModal();
        }}
      >
        {t("delete")}
      </button>
      <dialog ref={dialogRef} aria-labelledby={`${id}-title`} className={dialogClass}>
        <h2 id={`${id}-title`} className="font-display text-2xl">
          {t("deleteTitle")}
        </h2>
        <p className="mt-2">{summary}</p>
        <p className="mt-2 text-text-secondary">{t("deleteIntro")}</p>
        {error && (
          <p role="alert" className={`mt-4 ${alertText}`}>
            {error}
          </p>
        )}
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className={btnSecondary} onClick={() => dialogRef.current?.close()} disabled={busy}>
            {tc("back")}
          </button>
          <button type="button" className={btnPrimary} onClick={() => void remove()} disabled={busy}>
            {busy ? tc("loading") : t("confirmDelete")}
          </button>
        </div>
      </dialog>
    </div>
  );
}
