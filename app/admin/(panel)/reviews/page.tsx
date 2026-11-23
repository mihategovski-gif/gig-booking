// /admin/reviews: review moderation (plan sections 9.3 and 11). Pending
// reviews with Approve and Hide; published reviews with an optional public
// reply and Hide; hidden reviews can be published again.
import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminReviewCard } from "@/components/admin/review-card";
import { sectionLabel } from "@/components/admin/ui";
import { requireAdminPage } from "@/lib/admin-session";
import { adminT, reviewView } from "@/lib/admin-view";
import { supabaseAvailabilityData } from "@/lib/availability-data";
import { splitReviews } from "@/lib/reviews";
import { reviewService } from "@/lib/reviews-data";

export const metadata: Metadata = { title: adminT("reviews.title") };

export default function ReviewsPage() {
  return (
    <>
      <h1 className="font-display text-3xl">{adminT("reviews.heading")}</h1>
      <p className="mt-3 max-w-3xl text-text-secondary">{adminT("reviews.intro")}</p>
      <Suspense fallback={<p className="mt-6 text-text-secondary">{adminT("common.loading")}</p>}>
        <Reviews />
      </Suspense>
    </>
  );
}

async function Reviews() {
  await requireAdminPage();
  const [reviews, config] = await Promise.all([reviewService().list(), supabaseAvailabilityData.loadConfig()]);
  const ctx = { zone: config.settings.timezone, acts: config.acts };
  const { pending, approved, hidden } = splitReviews(reviews);
  const sections = [
    { id: "pending-reviews", title: adminT("reviews.pendingHeading"), empty: adminT("reviews.noPending"), list: pending },
    { id: "approved-reviews", title: adminT("reviews.approvedHeading"), empty: adminT("reviews.noApproved"), list: approved },
    { id: "hidden-reviews", title: adminT("reviews.hiddenHeading"), empty: adminT("reviews.noHidden"), list: hidden },
  ];
  return (
    <>
      {sections.map((s) => (
        <section key={s.id} className="mt-10" aria-labelledby={s.id}>
          <h2 id={s.id} className={sectionLabel}>
            {s.title}
          </h2>
          {s.list.length === 0 ? (
            <p className="mt-4 text-text-secondary">{s.empty}</p>
          ) : (
            <div className="mt-4 space-y-4">
              {s.list.map((r) => (
                <AdminReviewCard key={r.id} view={reviewView(r, ctx)} />
              ))}
            </div>
          )}
        </section>
      ))}
    </>
  );
}
