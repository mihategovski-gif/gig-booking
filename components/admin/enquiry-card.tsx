"use client";
// One enquiry in admin (plan sections 9.3 and 23): what the client asked
// about, their contact details, and Mark answered, Close and Create gig. The
// artist replies by their own email or phone; the app sends no replies.
// Create gig opens Add gig prefilled from the enquiry; saving it links the
// enquiry to the gig and marks it answered.
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { EnquiryView } from "@/lib/admin-view";
import { AddGig } from "./add-gig";
import { alertText, btnSecondary, card, sendJson } from "./ui";

export function EnquiryCard({
  view,
  acts,
  zone,
  today,
}: {
  view: EnquiryView;
  acts: { id: string; name: string }[];
  zone: string;
  today: string;
}) {
  const t = useTranslations("Admin");
  const router = useRouter();
  const cardRef = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Links in the "new enquiry" email open /admin/enquiries#enquiry-<id>; the card streams in after the hash was read.
  useEffect(() => {
    if (window.location.hash === `#enquiry-${view.id}`) cardRef.current?.scrollIntoView({ block: "start" });
  }, [view.id]);

  async function setStatus(status: "answered" | "closed") {
    setBusy(true);
    setError(null);
    const reply = await sendJson(`/api/admin/enquiries/${view.id}/status`, "POST", { status });
    setBusy(false);
    if (reply.status === 200) {
      router.refresh();
      return;
    }
    setError(
      reply.status === 401 ? t("common.signedOut") : reply.status === 404 ? t("enquiries.errors.not_found") : t("common.unknownError"),
    );
  }

  const none = t("enquiries.notGiven");
  const rows: [string, React.ReactNode][] = [
    [t("enquiries.preferredStart"), view.preferredStart ?? none],
    [t("enquiries.length"), view.lengthLabel ?? none],
    [t("enquiries.acts"), view.actsLabel ?? none],
    [t("enquiries.client"), view.clientName],
    [
      t("enquiries.email"),
      <a key="email" href={`mailto:${view.email}`} className="text-accent underline underline-offset-2 break-all">
        {view.email}
      </a>,
    ],
    [
      t("enquiries.phone"),
      view.phone ? (
        <a key="phone" href={`tel:${view.phone.replace(/[^\d+]/g, "")}`} className="text-accent underline underline-offset-2">
          {view.phone}
        </a>
      ) : (
        none
      ),
    ],
    [t("enquiries.language"), view.localeLabel],
    [t("enquiries.received"), view.receivedLabel],
  ];

  const tone =
    view.status === "new" ? "border-accent text-accent" : view.status === "answered" ? "border-text-secondary text-text" : "border-divider text-text-secondary";
  const activeActs = new Set(acts.map((a) => a.id));

  return (
    <article
      ref={cardRef}
      id={`enquiry-${view.id}`}
      className={`${card} scroll-mt-6 target:border-accent`}
      data-testid="enquiry-card"
      data-status={view.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl">{view.desiredDateLabel}</h2>
          <p className="mt-1 text-text-secondary">{view.clientName}</p>
        </div>
        <span className={`inline-flex items-center rounded-full border px-3 py-1 text-sm ${tone}`} data-testid="enquiry-status">
          {view.statusLabel}
        </span>
      </div>

      <dl className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-sm text-muted">{name}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
        {view.message && (
          <div className="contents">
            <dt className="text-sm text-muted">{t("enquiries.message")}</dt>
            <dd className="whitespace-pre-line break-words">{view.message}</dd>
          </div>
        )}
        {view.bookingCode && (
          <div className="contents">
            <dt className="text-sm text-muted">{t("enquiries.gig")}</dt>
            <dd>
              <a href={`/admin/gigs#booking-${view.bookingCode}`} className="font-mono text-accent underline underline-offset-2" data-testid="enquiry-gig">
                {view.bookingCode}
              </a>
            </dd>
          </div>
        )}
      </dl>

      {error && (
        <p role="alert" className={`mt-4 ${alertText}`}>
          {error}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-start gap-3 border-t border-divider pt-5">
        {!view.bookingId && (
          <AddGig
            className=""
            acts={acts}
            zone={zone}
            today={today}
            enquiryId={view.id}
            triggerLabel={t("enquiries.createGig")}
            prefill={{
              acts: view.acts.filter((a) => activeActs.has(a)),
              date: view.desiredDate,
              start: view.preferredStart ?? "20:00",
              hours: view.hours != null ? String(view.hours) : "2",
              clientName: view.clientName,
              email: view.email,
              phone: view.phone ?? "",
              locale: view.locale,
            }}
          />
        )}
        {view.status !== "answered" && (
          <button type="button" className={btnSecondary} disabled={busy} onClick={() => void setStatus("answered")}>
            {busy ? t("enquiries.working") : t("enquiries.markAnswered")}
          </button>
        )}
        {view.status !== "closed" && (
          <button type="button" className={btnSecondary} disabled={busy} onClick={() => void setStatus("closed")}>
            {t("enquiries.close")}
          </button>
        )}
      </div>
    </article>
  );
}
