"use client";
// Add gig (plan section 19): a gig agreed by phone or in person. The server
// stores it as an accepted booking and writes its Gigs calendar event.
//
// - Another booking in the way: the clashing booking is named and there is no
//   override (edge case 13).
// - Something busy in Google Calendar or a blocked period: a warning with
//   "Add anyway", which suggests deleting a hand-made event for the same gig
//   (edge case 14).
// - From an enquiry ("Create gig", section 23): the form opens prefilled and
//   saving links the enquiry to the gig and marks it answered.
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { parseIsoDate, parseTimeOfDay, wallClockToUtc } from "@/lib/time";
import { formatConflict } from "./request-card";
import { alertText, btnPrimary, btnSecondary, input, label, sendJson } from "./ui";

type Conflict = { start: string; end: string };

export interface AddGigForm {
  acts: string[];
  date: string;
  start: string;
  hours: string;
  clientName: string;
  eventType: string;
  venueName: string;
  venueAddress: string;
  email: string;
  phone: string;
  guests: string;
  notes: string;
  locale: "mk" | "en";
  sendConfirmation: boolean;
}

type Form = AddGigForm;

export function AddGig({
  acts,
  zone,
  today,
  prefill,
  enquiryId,
  triggerLabel,
  className = "mt-6",
}: {
  acts: { id: string; name: string }[];
  zone: string;
  today: string;
  /** Values the form opens with, e.g. from an enquiry. */
  prefill?: Partial<AddGigForm>;
  /** Create gig from this enquiry. */
  enquiryId?: string;
  triggerLabel?: string;
  className?: string;
}) {
  const t = useTranslations("Admin");
  const router = useRouter();
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  // While only one act is active (piano), it is chosen already.
  const onlyAct = acts.length === 1 ? [acts[0].id] : [];
  const empty: Form = {
    acts: onlyAct,
    date: today,
    start: "20:00",
    hours: "2",
    clientName: "",
    eventType: "",
    venueName: "",
    venueAddress: "",
    email: "",
    phone: "",
    guests: "",
    notes: "",
    locale: "mk",
    sendConfirmation: false,
  };
  const [form, setForm] = useState<Form>(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  const set = (patch: Partial<Form>) => {
    setConflicts(null);
    setForm((f) => {
      const next = { ...f, ...patch };
      if (!next.email.trim()) next.sendConfirmation = false;
      return next;
    });
  };

  function open() {
    const merged = { ...empty, ...prefill };
    setForm(merged.acts.length === 0 ? { ...merged, acts: onlyAct } : merged);
    setError(null);
    setConflicts(null);
    setAdded(null);
    dialogRef.current?.showModal();
  }

  async function submit(force: boolean) {
    setError(null);
    if (form.acts.length === 0) return setError(t("gigs.errors.noActs"));
    const day = parseIsoDate(form.date);
    if (!day || !/^\d{2}:\d{2}$/.test(form.start)) return setError(t("gigs.errors.invalid"));
    const minutes = parseTimeOfDay(form.start);
    const start = wallClockToUtc({ ...day, hour: Math.floor(minutes / 60), minute: minutes % 60 }, zone);
    if (!start) return setError(t("gigs.errors.invalid_time"));
    const hours = Number(form.hours);
    if (!(hours > 0)) return setError(t("gigs.errors.invalid"));

    setBusy(true);
    const reply = await sendJson("/api/admin/bookings", "POST", {
      acts: form.acts,
      start: start.toISO(),
      hours,
      clientName: form.clientName,
      eventType: form.eventType,
      venueName: form.venueName,
      venueAddress: form.venueAddress || null,
      email: form.email || null,
      phone: form.phone || null,
      guests: form.guests.trim() ? Number(form.guests) : null,
      notes: form.notes || null,
      locale: form.locale,
      sendConfirmation: form.sendConfirmation,
      force,
      ...(enquiryId ? { enquiryId } : {}),
    });
    setBusy(false);

    if (reply.status === 201) {
      const code = String((reply.body.booking as { code?: string } | undefined)?.code ?? "");
      dialogRef.current?.close();
      setAdded(
        !enquiryId
          ? t("gigs.added", { code })
          : reply.body.enquiryLinked === true
            ? t("enquiries.gigCreated", { code })
            : t("enquiries.gigCreatedNotLinked", { code }),
      );
      router.refresh();
      return;
    }
    const code = String(reply.body.error ?? "");
    if (reply.status === 409 && code === "calendar_conflict") {
      setConflicts((reply.body.conflicts as Conflict[]) ?? []);
      return;
    }
    if (reply.status === 409 && code === "slot_taken") return setError(t("gigs.errors.add_slot_taken", { code: String(reply.body.clashCode ?? "?") }));
    if (reply.status === 401) return setError(t("common.signedOut"));
    if (reply.status === 503) return setError(t("common.calendarUnavailable"));
    if (reply.status === 400) return setError(t("gigs.errors.invalid"));
    setError(t("common.unknownError"));
  }

  const dialogClass =
    "m-auto max-h-[calc(100vh-2rem)] w-[min(40rem,calc(100vw-2rem))] overflow-y-auto rounded-card border border-divider bg-surface p-6 text-text backdrop:bg-black/70";
  const field = (key: keyof Form, text: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className={label}>
      {text}
      <input
        {...props}
        name={key}
        value={String(form[key])}
        onChange={(e) => set({ [key]: e.target.value } as Partial<Form>)}
        className={input}
      />
    </label>
  );

  return (
    <div className={className}>
      <button type="button" className={btnPrimary} onClick={open}>
        {triggerLabel ?? t("gigs.add")}
      </button>
      {added && (
        <p role="status" className="mt-3 text-text" data-testid="gig-added">
          {added}
        </p>
      )}

      <dialog ref={dialogRef} aria-labelledby={`${id}-title`} className={dialogClass}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(false);
          }}
        >
          <h2 id={`${id}-title`} className="font-display text-2xl">
            {t("gigs.addTitle")}
          </h2>
          <p className="mt-2 text-sm text-text-secondary">{t("gigs.addIntro")}</p>

          <fieldset className="mt-5">
            <legend className={label}>{t("gigs.addActs")}</legend>
            <div className="mt-1 flex flex-wrap gap-4">
              {acts.map((a) => (
                <label key={a.id} className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-5 accent-accent"
                    checked={form.acts.includes(a.id)}
                    onChange={(e) => set({ acts: e.target.checked ? [...form.acts, a.id] : form.acts.filter((x) => x !== a.id) })}
                  />
                  {a.name}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            {field("date", t("gigs.addDate"), { type: "date", required: true })}
            {field("start", t("gigs.addStart"), { type: "time", required: true })}
            {field("hours", t("gigs.addLength"), { type: "number", required: true, min: 0.25, max: 24, step: 0.25 })}
          </div>
          <p className="mt-2 text-sm text-muted">{t("gigs.addLengthHint")}</p>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {field("clientName", t("gigs.addClientName"), { required: true, maxLength: 120 })}
            {field("eventType", t("gigs.addEventType"), { required: true, maxLength: 80 })}
            {field("venueName", t("gigs.addVenueName"), { required: true, maxLength: 160 })}
            {field("venueAddress", t("gigs.addVenueAddress"), { maxLength: 300 })}
            {field("email", t("gigs.addEmail"), { type: "email", maxLength: 254 })}
            {field("phone", t("gigs.addPhone"), { type: "tel", minLength: 5, maxLength: 40 })}
            {field("guests", t("gigs.addGuests"), { type: "number", min: 1, max: 100000, step: 1 })}
          </div>
          <label className={`${label} mt-4`}>
            {t("gigs.addNotes")}
            <textarea name="notes" value={form.notes} maxLength={2000} rows={3} onChange={(e) => set({ notes: e.target.value })} className={input} />
          </label>

          <fieldset className="mt-4">
            <legend className={label}>{t("gigs.addLocale")}</legend>
            <div className="mt-1 flex flex-wrap gap-4">
              {(["mk", "en"] as const).map((l) => (
                <label key={l} className="flex min-h-11 items-center gap-2">
                  <input type="radio" name="locale" className="size-5 accent-accent" checked={form.locale === l} onChange={() => set({ locale: l })} />
                  {t(l === "mk" ? "gigs.localeMk" : "gigs.localeEn")}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="mt-2 flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              className="size-5 accent-accent"
              checked={form.sendConfirmation}
              disabled={!form.email.trim()}
              aria-describedby={`${id}-confirm-hint`}
              onChange={(e) => set({ sendConfirmation: e.target.checked })}
            />
            {t("gigs.addSendConfirmation")}
          </label>
          <p id={`${id}-confirm-hint`} className="text-sm text-muted">
            {t("gigs.addSendConfirmationHint")}
          </p>

          {error && (
            <p role="alert" className={`mt-4 ${alertText}`}>
              {error}
            </p>
          )}
          {conflicts && (
            <div role="alert" className="mt-4 rounded-card border border-accent-2 p-4" data-testid="add-gig-conflict">
              <p className="font-semibold">{t("gigs.addConflictTitle")}</p>
              <p className="mt-1 text-text-secondary">{t("gigs.addConflictIntro")}</p>
              <ul className="mt-2 list-disc pl-5 text-text-secondary">
                {conflicts.map((c) => (
                  <li key={`${c.start}-${c.end}`}>{formatConflict(c, zone)}</li>
                ))}
              </ul>
              <p className="mt-2 text-sm text-text-secondary">{t("gigs.addConflictHint")}</p>
              <button type="button" className={`${btnPrimary} mt-4`} onClick={() => void submit(true)} disabled={busy}>
                {busy ? t("requests.working") : t("gigs.addAnyway")}
              </button>
            </div>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" className={btnSecondary} onClick={() => dialogRef.current?.close()} disabled={busy}>
              {t("common.back")}
            </button>
            {!conflicts && (
              <button type="submit" className={btnPrimary} disabled={busy}>
                {busy ? t("requests.working") : t("gigs.addSubmit")}
              </button>
            )}
          </div>
        </form>
      </dialog>
    </div>
  );
}
