"use client";
// One booking request (plan section 9.3): details, an optional message to the
// client, Decline and Accept. Accept reads the calendars fresh; when something
// is busy at that time a dialog lists it and offers "Accept anyway".
import { DateTime } from "luxon";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import type { BookingView } from "@/lib/admin-view";
import { alertText, btnPrimary, btnSecondary, card, input, label, sendJson } from "./ui";

type Conflict = { start: string; end: string };

export function formatConflict(c: Conflict, zone: string): string {
  const s = DateTime.fromISO(c.start).setZone(zone);
  const e = DateTime.fromISO(c.end).setZone(zone);
  const sameDay = s.toISODate() === e.toISODate();
  return `${s.toFormat("dd.MM.yyyy HH:mm")} – ${sameDay ? e.toFormat("HH:mm") : e.toFormat("dd.MM.yyyy HH:mm")}`;
}

export function StatusPill({ view }: { view: BookingView }) {
  const tone =
    view.status === "pending" && view.holdLive
      ? "border-accent text-accent"
      : view.status === "accepted"
        ? "border-text-secondary text-text"
        : "border-divider text-muted";
  return (
    <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm ${tone}`}>
      <span>{view.statusLabel}</span>
      {view.expiryLabel && <span className="text-text-secondary">· {view.expiryLabel}</span>}
    </span>
  );
}

/** The booking's history (plan section 24): cancels and time changes, by the client or the artist. */
export function BookingHistory({ lines }: { lines: string[] }) {
  const t = useTranslations("Admin");
  if (lines.length === 0) return null;
  return (
    <div className="mt-4 border-t border-divider pt-4" data-testid="booking-history">
      <p className="text-sm text-muted">{t("changes.heading")}</p>
      <ul className="mt-1 space-y-1 text-sm">
        {lines.map((line, i) => (
          <li key={i} className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RequestCard({ view, zone }: { view: BookingView; zone: string }) {
  const t = useTranslations("Admin");
  const router = useRouter();
  const messageId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const actionable = view.status === "pending";

  // Links in emails open /admin#booking-<code>; the card streams in after the hash was read.
  useEffect(() => {
    if (window.location.hash === `#booking-${view.code}`) cardRef.current?.scrollIntoView({ block: "start" });
  }, [view.code]);

  function explain(status: number, body: Record<string, unknown>): string {
    if (status === 401) return t("common.signedOut");
    if (status === 503) return t("common.calendarUnavailable");
    const code = String(body.error ?? "");
    if (["not_pending", "hold_lapsed", "gig_started", "not_found"].includes(code)) return t(`requests.errors.${code}` as "requests.errors.not_pending");
    return t("common.unknownError");
  }

  async function act(action: "accept" | "decline", force = false) {
    setBusy(true);
    setError(null);
    const reply = await sendJson(`/api/admin/bookings/${view.id}/${action}`, "POST", {
      message: message.trim() || null,
      ...(action === "accept" && force ? { force: true } : {}),
    });
    setBusy(false);
    if (reply.status === 200) {
      dialogRef.current?.close();
      router.refresh();
      return;
    }
    if (reply.status === 409 && reply.body.error === "calendar_conflict") {
      setConflicts((reply.body.conflicts as Conflict[]) ?? []);
      dialogRef.current?.showModal();
      return;
    }
    dialogRef.current?.close();
    setError(explain(reply.status, reply.body));
  }

  const rows: [string, string | null][] = [
    [t("requests.client"), view.clientName],
    [t("requests.phone"), view.phone],
    [t("requests.email"), view.email],
    [t("requests.venue"), [view.venueName, view.venueAddress].filter(Boolean).join(", ")],
    [t("requests.guests"), view.guests == null ? null : String(view.guests)],
    [t("requests.notes"), view.notes],
    [t("requests.yourMessage"), view.artistMessage],
    [t("requests.received"), view.receivedLabel],
  ];

  return (
    <article
      ref={cardRef}
      id={`booking-${view.code}`}
      data-testid="request-card"
      data-code={view.code}
      className={`${card} scroll-mt-6 target:border-accent`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-xl">
            {view.eventType} · {view.actsLabel}
          </h3>
          <p className="mt-1 text-text-secondary">
            {view.dateLabel}, {view.timeLabel} ({view.lengthLabel})
          </p>
        </div>
        <StatusPill view={view} />
      </div>
      {view.calendarMismatch && (
        <p className={`mt-3 text-sm font-semibold ${alertText}`} data-testid="mismatch-note">
          {t("requests.mismatch")}
        </p>
      )}

      <dl className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
        {rows
          .filter(([, value]) => value)
          .map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-sm text-muted">{name}</dt>
              <dd className="whitespace-pre-line break-words">{value}</dd>
            </div>
          ))}
        <div className="contents">
          <dt className="text-sm text-muted">{t("common.code")}</dt>
          <dd className="font-mono">{view.code}</dd>
        </div>
      </dl>

      <BookingHistory lines={view.changeLines} />

      {actionable && (
        <div className="mt-5 border-t border-divider pt-5">
          <label htmlFor={messageId} className={label}>
            {t("requests.message")}
          </label>
          <textarea
            id={messageId}
            value={message}
            maxLength={1000}
            rows={2}
            onChange={(e) => setMessage(e.target.value)}
            className={input}
          />
          <p className="mt-1 text-sm text-muted">{t("requests.messageHint")}</p>
          {error && (
            <p role="alert" className={`mt-3 ${alertText}`}>
              {error}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" className={btnSecondary} disabled={busy} onClick={() => act("decline")}>
              {busy ? t("requests.working") : t("requests.decline")}
            </button>
            {view.holdLive && (
              <button type="button" className={btnPrimary} disabled={busy} onClick={() => act("accept")}>
                {busy ? t("requests.working") : t("requests.accept")}
              </button>
            )}
          </div>
        </div>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby={`${messageId}-conflict`}
        className="m-auto max-w-lg rounded-card border border-divider bg-surface p-6 text-text backdrop:bg-black/70"
      >
        <h4 id={`${messageId}-conflict`} className="font-display text-xl">
          {t("requests.conflictTitle")}
        </h4>
        <p className="mt-3 text-text-secondary">{t("requests.conflictIntro")}</p>
        <ul className="mt-3 list-disc space-y-1 pl-5" data-testid="conflicts">
          {conflicts.map((c) => (
            <li key={`${c.start}-${c.end}`}>{formatConflict(c, zone)}</li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className={btnSecondary} onClick={() => dialogRef.current?.close()} disabled={busy}>
            {t("common.back")}
          </button>
          <button type="button" className={btnPrimary} onClick={() => act("accept", true)} disabled={busy}>
            {busy ? t("requests.working") : t("requests.acceptAnyway")}
          </button>
        </div>
      </dialog>
    </article>
  );
}
