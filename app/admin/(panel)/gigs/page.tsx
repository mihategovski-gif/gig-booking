// /admin/gigs: accepted gigs, upcoming and past (plan section 9.3).
// "Add gig" (manual gigs) comes with milestone 9.
import type { Metadata } from "next";
import { DateTime } from "luxon";
import { Suspense } from "react";
import { GigActions } from "@/components/admin/gig-actions";
import { card, sectionLabel } from "@/components/admin/ui";
import { adminBookingService } from "@/lib/admin-data";
import { requireAdminPage } from "@/lib/admin-session";
import { adminT, bookingView, splitGigs, type BookingView } from "@/lib/admin-view";
import { supabaseAvailabilityData } from "@/lib/availability-data";

export const metadata: Metadata = { title: adminT("gigs.title") };

export default function GigsPage() {
  return (
    <>
      <h1 className="font-display text-3xl">{adminT("gigs.heading")}</h1>
      <Suspense fallback={<p className="mt-6 text-text-secondary">{adminT("common.loading")}</p>}>
        <Gigs />
      </Suspense>
    </>
  );
}

function syncLabel(v: BookingView): string {
  if (v.calendarSyncFailed) return adminT("gigs.syncFailed");
  return v.onCalendar ? adminT("gigs.onCalendar") : adminT("gigs.notOnCalendar");
}

function GigTable({ title, views, zone, id }: { title: string; views: BookingView[]; zone: string; id: string }) {
  return (
    <section className="mt-10" aria-labelledby={id}>
      <h2 id={id} className={sectionLabel}>
        {title}
      </h2>
      {views.length === 0 ? (
        <p className="mt-4 text-text-secondary">{adminT("gigs.none")}</p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-card border border-divider">
          <table className="w-full min-w-[48rem] text-left">
            <thead className="bg-surface text-sm text-text-secondary">
              <tr>
                <th scope="col" className="p-3 font-normal">{adminT("gigs.date")}</th>
                <th scope="col" className="p-3 font-normal">{adminT("gigs.time")}</th>
                <th scope="col" className="p-3 font-normal">{adminT("gigs.acts")}</th>
                <th scope="col" className="p-3 font-normal">{adminT("gigs.event")}</th>
                <th scope="col" className="p-3 font-normal">{adminT("gigs.calendar")}</th>
                <th scope="col" className="p-3 font-normal">{adminT("gigs.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {views.map((v) => (
                <tr key={v.id} id={`booking-${v.code}`} data-testid="gig-row" data-code={v.code} className="border-t border-divider align-top">
                  <td className="p-3">{v.dateLabel}</td>
                  <td className="p-3 whitespace-nowrap">
                    {v.timeLabel}
                    <span className="block text-sm text-muted">{v.lengthLabel}</span>
                  </td>
                  <td className="p-3">{v.actsLabel}</td>
                  <td className="p-3">
                    {v.eventType}
                    <span className="block text-sm text-text-secondary">
                      {v.venueName} · {v.clientName}
                      {v.phone ? ` · ${v.phone}` : ""}
                    </span>
                    <span className="block font-mono text-sm text-muted">
                      {v.code}
                      {v.source === "manual" ? ` · ${adminT("common.manual")}` : ""}
                    </span>
                  </td>
                  <td className={`p-3 text-sm ${v.calendarSyncFailed ? "font-semibold text-accent-2" : "text-text-secondary"}`}>{syncLabel(v)}</td>
                  <td className="p-3">
                    <GigActions view={v} zone={zone} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

async function Gigs() {
  await requireAdminPage();
  const now = DateTime.utc();
  const [bookings, config] = await Promise.all([adminBookingService().list(), supabaseAvailabilityData.loadConfig()]);
  const zone = config.settings.timezone;
  const ctx = { zone, acts: config.acts };
  const { upcoming, past, syncFailed } = splitGigs(bookings, now);

  return (
    <>
      {syncFailed.length > 0 && (
        <div role="status" className={`${card} mt-6 border-accent-2`}>
          <p className="font-semibold">{adminT("gigs.syncTitle")}</p>
          <p className="mt-1 text-text-secondary">{adminT("gigs.syncIntro")}</p>
          <ul className="mt-2 list-disc pl-5">
            {syncFailed.map((b) => {
              const v = bookingView(b, ctx, now);
              return (
                <li key={b.id}>
                  <span className="font-mono">{v.code}</span> · {v.statusLabel} · {v.dateLabel}, {v.timeLabel}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <GigTable id="upcoming-heading" title={adminT("gigs.upcoming")} views={upcoming.map((b) => bookingView(b, ctx, now))} zone={zone} />
      <GigTable id="past-heading" title={adminT("gigs.past")} views={past.map((b) => bookingView(b, ctx, now))} zone={zone} />
    </>
  );
}
