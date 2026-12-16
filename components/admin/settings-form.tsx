"use client";
// Admin settings (plan sections 4 and 9.3): calendars, booking rules,
// per-weekday hours, acts, social links, client changes and contact details,
// service area and the gallery's upload limit and video sites, saved together.
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import type { SettingsWarnings } from "@/lib/admin-api";
import type { SettingsForm as Form } from "@/lib/admin-settings";
import { VIDEO_HOSTS, type VideoHost } from "@/lib/types";
import { alertText, btnPrimary, btnSecondary, card, input, label, sectionLabel, sendJson } from "./ui";

const CALENDAR_ID = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const HOST_NAMES: Record<VideoHost, string> = { youtube: "YouTube", vimeo: "Vimeo" };

function Field({ text, hint, children }: { text: string; hint?: string; children: ReactNode }) {
  return (
    <label className={label}>
      {text}
      {children}
      {hint && <span className="mt-1 block text-sm text-muted">{hint}</span>}
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={card}>
      <h2 className={sectionLabel}>{title}</h2>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

export function SettingsForm({ initial, warnings: initialWarnings, weekdays }: { initial: Form; warnings: SettingsWarnings; weekdays: string[] }) {
  const t = useTranslations("Admin.settings");
  const router = useRouter();
  const [form, setForm] = useState<Form>(initial);
  const [blockingText, setBlockingText] = useState(initial.settings.blockingCalendarIds.join("\n"));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<SettingsWarnings>(initialWarnings);

  const s = form.settings;
  const set = (patch: Partial<Form["settings"]>) => {
    setSaved(false);
    setForm((f) => ({ ...f, settings: { ...f.settings, ...patch } }));
  };
  const setHour = (i: number, patch: Partial<Form["bookableHours"][number]>) => {
    setSaved(false);
    setForm((f) => ({ ...f, bookableHours: f.bookableHours.map((h, j) => (j === i ? { ...h, ...patch } : h)) }));
  };
  const setAct = (i: number, patch: Partial<Form["acts"][number]>) => {
    setSaved(false);
    setForm((f) => ({ ...f, acts: f.acts.map((a, j) => (j === i ? { ...a, ...patch } : a)) }));
  };
  const setLink = (i: number, patch: Partial<Form["settings"]["socialLinks"][number]>) =>
    set({ socialLinks: s.socialLinks.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const num = (v: string) => (v.trim() === "" ? NaN : Number(v));

  async function save() {
    const blocking = blockingText
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const found: string[] = [];
    for (const id of [...blocking, s.gigsCalendarId.trim()].filter(Boolean)) {
      if (!CALENDAR_ID.test(id)) found.push(t("badCalendarId", { id }));
    }
    if (s.gigsCalendarId.trim() && blocking.includes(s.gigsCalendarId.trim())) found.push(t("sameCalendar"));
    if (s.maxHours < s.minHours) found.push(t("minMax"));
    if (!form.acts.some((a) => a.isActive)) found.push(t("oneActive"));
    if (found.length) {
      setProblems(found);
      return;
    }

    setBusy(true);
    setProblems([]);
    const body = { ...form, settings: { ...s, blockingCalendarIds: blocking, gigsCalendarId: s.gigsCalendarId.trim() } };
    const reply = await sendJson("/api/admin/settings", "PUT", body);
    setBusy(false);
    if (reply.status === 200) {
      const { warnings: nextWarnings, ...rest } = reply.body as unknown as Form & { warnings?: SettingsWarnings };
      const next = rest as Form;
      setForm(next);
      if (nextWarnings) setWarnings(nextWarnings);
      setBlockingText(next.settings.blockingCalendarIds.join("\n"));
      setSaved(true);
      router.refresh();
      return;
    }
    const issues = (reply.body.issues as { path: string; message: string }[] | undefined) ?? [];
    setProblems(issues.length ? issues.map((i) => `${i.path}: ${i.message}`) : [String(reply.body.error ?? reply.status)]);
  }

  return (
    <form
      className="mt-6 space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Section title={t("calendars")}>
        <p className="text-text-secondary">{t("busyHelp")}</p>
        <Field text={t("blocking")} hint={t("blockingHint")}>
          <textarea
            name="blockingCalendarIds"
            rows={3}
            value={blockingText}
            onChange={(e) => {
              setSaved(false);
              setBlockingText(e.target.value);
            }}
            className={`${input} font-mono text-sm`}
          />
        </Field>
        <Field text={t("gigs")} hint={t("gigsHint")}>
          <input
            name="gigsCalendarId"
            value={s.gigsCalendarId}
            onChange={(e) => set({ gigsCalendarId: e.target.value })}
            className={`${input} font-mono text-sm`}
          />
        </Field>
      </Section>

      <Section title={t("booking")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field text={t("timezone")}>
            <input value={s.timezone} onChange={(e) => set({ timezone: e.target.value })} className={input} required />
          </Field>
          <Field text={t("slotStep")}>
            <select value={s.slotStepMin} onChange={(e) => set({ slotStepMin: Number(e.target.value) as 15 | 30 | 60 })} className={input}>
              {[15, 30, 60].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field text={t("minHours")}>
            <input type="number" min={0.5} max={24} step={0.5} required value={s.minHours} onChange={(e) => set({ minHours: num(e.target.value) })} className={input} />
          </Field>
          <Field text={t("maxHours")}>
            <input type="number" min={0.5} max={24} step={0.5} required value={s.maxHours} onChange={(e) => set({ maxHours: num(e.target.value) })} className={input} />
          </Field>
          <Field text={t("durationStep")}>
            <select value={s.durationStepMin} onChange={(e) => set({ durationStepMin: Number(e.target.value) as 30 | 60 })} className={input}>
              {[30, 60].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field text={t("minNotice")}>
            <input type="number" min={0} max={8760} step={1} required value={s.minNoticeHours} onChange={(e) => set({ minNoticeHours: num(e.target.value) })} className={input} />
          </Field>
          <Field text={t("horizon")}>
            <input type="number" min={1} max={1095} step={1} required value={s.horizonDays} onChange={(e) => set({ horizonDays: num(e.target.value) })} className={input} />
          </Field>
          <Field text={t("pendingExpiry")} hint={t("pendingExpiryHint")}>
            <input type="number" min={1} max={720} step={1} required value={s.pendingExpiryHours} onChange={(e) => set({ pendingExpiryHours: num(e.target.value) })} className={input} />
          </Field>
          <Field text={t("reviewDays")}>
            <input type="number" min={1} max={365} step={1} required value={s.reviewLinkDays} onChange={(e) => set({ reviewLinkDays: num(e.target.value) })} className={input} />
          </Field>
          <Field text={t("retention")} hint={t("retentionHint")}>
            <input type="number" min={1} max={120} step={1} required value={s.retentionMonths} onChange={(e) => set({ retentionMonths: num(e.target.value) })} className={input} />
          </Field>
          <Field text={t("enquiryRetention")} hint={t("enquiryRetentionHint")}>
            <input type="number" min={1} max={120} step={1} required value={s.enquiryRetentionMonths} onChange={(e) => set({ enquiryRetentionMonths: num(e.target.value) })} className={input} />
          </Field>
        </div>
      </Section>

      <Section title={t("hours")}>
        <p className="text-text-secondary">{t("hoursHint")}</p>
        <div className="space-y-3">
          {form.bookableHours.map((h, i) => (
            <fieldset key={h.weekday} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[10rem_1fr_1fr_auto]">
              <legend className="sr-only">{weekdays[h.weekday - 1]}</legend>
              <span aria-hidden="true" className="col-span-2 font-semibold sm:col-span-1 sm:pb-3">
                {weekdays[h.weekday - 1]}
              </span>
              <Field text={t("opens")}>
                <input type="time" required value={h.opensAt} disabled={h.isClosed} onChange={(e) => setHour(i, { opensAt: e.target.value })} className={input} />
              </Field>
              <Field text={t("closes")}>
                <input type="time" required value={h.closesAt} disabled={h.isClosed} onChange={(e) => setHour(i, { closesAt: e.target.value })} className={input} />
              </Field>
              <label className="col-span-2 flex min-h-11 items-center gap-2 sm:col-span-1">
                <input type="checkbox" checked={h.isClosed} onChange={(e) => setHour(i, { isClosed: e.target.checked })} className="size-5 accent-accent" />
                {t("closed")}
              </label>
            </fieldset>
          ))}
        </div>
      </Section>

      <Section title={t("acts")}>
        {form.acts.map((a, i) => (
          <fieldset key={a.id} className="space-y-3 border-t border-divider pt-4 first:border-t-0 first:pt-0">
            <legend className="font-semibold">{a.nameMk}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field text={t("nameMk")}>
                <input required maxLength={60} value={a.nameMk} onChange={(e) => setAct(i, { nameMk: e.target.value })} className={input} />
              </Field>
              <Field text={t("nameEn")}>
                <input required maxLength={60} value={a.nameEn} onChange={(e) => setAct(i, { nameEn: e.target.value })} className={input} />
              </Field>
              <Field text={t("descriptionMk")}>
                <textarea rows={3} maxLength={2000} value={a.descriptionMk} onChange={(e) => setAct(i, { descriptionMk: e.target.value })} className={input} />
              </Field>
              <Field text={t("descriptionEn")}>
                <textarea rows={3} maxLength={2000} value={a.descriptionEn} onChange={(e) => setAct(i, { descriptionEn: e.target.value })} className={input} />
              </Field>
              <Field text={t("setup")}>
                <input type="number" min={0} max={600} step={1} required value={a.setupMin} onChange={(e) => setAct(i, { setupMin: num(e.target.value) })} className={input} />
              </Field>
              <Field text={t("teardown")}>
                <input type="number" min={0} max={600} step={1} required value={a.teardownMin} onChange={(e) => setAct(i, { teardownMin: num(e.target.value) })} className={input} />
              </Field>
              <Field text={t("order")}>
                <input type="number" min={0} max={100} step={1} required value={a.sortOrder} onChange={(e) => setAct(i, { sortOrder: num(e.target.value) })} className={input} />
              </Field>
              <label className="flex min-h-11 items-center gap-2 self-end">
                <input type="checkbox" checked={a.isActive} onChange={(e) => setAct(i, { isActive: e.target.checked })} className="size-5 accent-accent" />
                {t("active")}
              </label>
            </div>
          </fieldset>
        ))}
      </Section>

      <Section title={t("social")}>
        <p className="text-text-secondary">{t("socialHint")}</p>
        {s.socialLinks.map((l, i) => (
          <div key={i} className="grid items-end gap-3 sm:grid-cols-[12rem_1fr_auto]">
            <Field text={t("platform")}>
              <input required maxLength={40} value={l.platform} onChange={(e) => setLink(i, { platform: e.target.value })} className={input} />
            </Field>
            <Field text={t("url")}>
              <input type="url" value={l.url} onChange={(e) => setLink(i, { url: e.target.value })} className={input} />
            </Field>
            <button type="button" className={btnSecondary} onClick={() => set({ socialLinks: s.socialLinks.filter((_, j) => j !== i) })}>
              {t("removeLink")}
            </button>
          </div>
        ))}
        {s.socialLinks.length < 12 && (
          <button type="button" className={btnSecondary} onClick={() => set({ socialLinks: [...s.socialLinks, { platform: "", url: "" }] })}>
            {t("addLink")}
          </button>
        )}
      </Section>

      <Section title={t("clientChanges")}>
        <Field text={t("clientChangeDays")} hint={t("clientChangeDaysHint")}>
          <input
            name="clientChangeDays"
            type="number"
            min={0}
            max={60}
            step={1}
            required
            value={s.clientChangeDays}
            onChange={(e) => set({ clientChangeDays: num(e.target.value) })}
            className={input}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field text={t("contactEmail")} hint={t("contactEmailHint")}>
            <input
              name="contactEmail"
              type="email"
              maxLength={200}
              value={s.contactEmail}
              onChange={(e) => set({ contactEmail: e.target.value })}
              className={input}
            />
          </Field>
          <Field text={t("contactPhone")} hint={t("contactPhoneHint")}>
            <input
              name="contactPhone"
              type="tel"
              maxLength={40}
              value={s.contactPhone}
              onChange={(e) => set({ contactPhone: e.target.value })}
              className={input}
            />
          </Field>
        </div>
        {warnings.contactEmailIsAdmin && (
          <p role="status" className={alertText} data-testid="contact-admin-warning">
            {t("contactIsAdmin")}
          </p>
        )}
      </Section>

      <Section title={t("area")}>
        <Field text={t("serviceArea")} hint={t("serviceAreaHint")}>
          <input maxLength={80} value={s.serviceArea} onChange={(e) => set({ serviceArea: e.target.value })} className={input} />
        </Field>
      </Section>

      <Section title={t("gallery")}>
        <Field text={t("galleryMaxUpload")} hint={t("galleryMaxUploadHint")}>
          <input type="number" min={1} max={20} step={1} required value={s.galleryMaxUploadMb} onChange={(e) => set({ galleryMaxUploadMb: num(e.target.value) })} className={input} />
        </Field>
        <fieldset>
          <legend className={label}>{t("videoHosts")}</legend>
          <div className="mt-1 flex flex-wrap gap-x-6">
            {VIDEO_HOSTS.map((host) => (
              <label key={host} className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5 accent-accent"
                  checked={s.videoHosts.includes(host)}
                  onChange={(e) => set({ videoHosts: e.target.checked ? VIDEO_HOSTS.filter((h) => h === host || s.videoHosts.includes(h)) : s.videoHosts.filter((h) => h !== host) })}
                />
                {HOST_NAMES[host]}
              </label>
            ))}
          </div>
          <p className="mt-1 text-sm text-muted">{t("videoHostsHint")}</p>
        </fieldset>
      </Section>

      <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-4 border-t border-divider bg-bg/95 px-4 py-4">
        <button type="submit" className={btnPrimary} disabled={busy}>
          {busy ? "…" : t("save")}
        </button>
        <div aria-live="polite" className="flex-1">
          {saved && <p className="text-text-secondary">{t("saved")}</p>}
          {problems.length > 0 && (
            <div role="alert" className={alertText} data-testid="settings-problems">
              <p>{t("notSaved")}</p>
              <ul className="list-disc pl-5">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </form>
  );
}
