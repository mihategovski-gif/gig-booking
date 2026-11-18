// /admin: booking requests (plan section 9.3). Pending first.
import type { Metadata } from "next";
import { DateTime } from "luxon";
import { Suspense } from "react";
import { RequestCard } from "@/components/admin/request-card";
import { sectionLabel } from "@/components/admin/ui";
import { adminBookingService } from "@/lib/admin-data";
import { requireAdminPage } from "@/lib/admin-session";
import { adminT, bookingView, splitRequests } from "@/lib/admin-view";
import { supabaseAvailabilityData } from "@/lib/availability-data";

export const metadata: Metadata = { title: adminT("requests.title") };

export default function RequestsPage() {
  return (
    <>
      <h1 className="font-display text-3xl">{adminT("requests.heading")}</h1>
      <Suspense fallback={<p className="mt-6 text-text-secondary">{adminT("common.loading")}</p>}>
        <Requests />
      </Suspense>
    </>
  );
}

async function Requests() {
  await requireAdminPage();
  const now = DateTime.utc();
  const [bookings, config] = await Promise.all([adminBookingService().list(), supabaseAvailabilityData.loadConfig()]);
  const zone = config.settings.timezone;
  const ctx = { zone, acts: config.acts };
  const { pending, others } = splitRequests(bookings, now);

  return (
    <>
      <section className="mt-8" aria-labelledby="pending-heading">
        <h2 id="pending-heading" className={sectionLabel}>
          {adminT("requests.pendingHeading")}
        </h2>
        {pending.length === 0 ? (
          <p className="mt-4 text-text-secondary">{adminT("requests.noPending")}</p>
        ) : (
          <div className="mt-4 space-y-4">
            {pending.map((b) => (
              <RequestCard key={b.id} view={bookingView(b, ctx, now)} zone={zone} />
            ))}
          </div>
        )}
      </section>
      <section className="mt-12" aria-labelledby="other-heading">
        <h2 id="other-heading" className={sectionLabel}>
          {adminT("requests.otherHeading")}
        </h2>
        {others.length === 0 ? (
          <p className="mt-4 text-text-secondary">{adminT("requests.noOther")}</p>
        ) : (
          <div className="mt-4 space-y-4">
            {others.map((b) => (
              <RequestCard key={b.id} view={bookingView(b, ctx, now)} zone={zone} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}
