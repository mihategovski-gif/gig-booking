// Admin screens behind sign-in: sidebar (Requests with count, Gigs, Blocked
// dates, Enquiries with the number of new ones, Gallery, Reviews with count, Settings,
// calendar connection status, sign out) and the
// "calendar access lost" banner.
// Everything that reads data streams in behind Suspense and renders nothing
// without the admin's session; each page checks the session itself too.
import { Suspense } from "react";
import { AdminNav } from "@/components/admin/admin-nav";
import { CalendarBanner } from "@/components/admin/calendar-banner";
import { SignOutButton } from "@/components/admin/sign-out-button";
import { calendarStatusStore, livePendingCount } from "@/lib/admin-data";
import { isAdminSession } from "@/lib/admin-session";
import { adminT } from "@/lib/admin-view";
import { supabaseAvailabilityData } from "@/lib/availability-data";
import { newEnquiryCount } from "@/lib/enquiries-data";
import { pendingReviewCount } from "@/lib/reviews-data";

async function PendingCount() {
  if (!(await isAdminSession())) return null;
  const count = await livePendingCount().catch(() => 0);
  if (count === 0) return null;
  return (
    <span className="rounded-full bg-accent px-2 text-sm font-semibold text-bg" aria-label={adminT("nav.pendingCount", { count })}>
      {count}
    </span>
  );
}

async function ReviewCount() {
  if (!(await isAdminSession())) return null;
  const count = await pendingReviewCount().catch(() => 0);
  if (count === 0) return null;
  return (
    <span className="rounded-full bg-accent px-2 text-sm font-semibold text-bg" aria-label={adminT("nav.pendingReviews", { count })}>
      {count}
    </span>
  );
}

async function EnquiryCount() {
  if (!(await isAdminSession())) return null;
  const count = await newEnquiryCount().catch(() => 0);
  if (count === 0) return null;
  return (
    <span className="rounded-full bg-accent px-2 text-sm font-semibold text-bg" aria-label={adminT("nav.newEnquiries", { count })}>
      {count}
    </span>
  );
}

async function loadStatus() {
  const [status, config] = await Promise.all([calendarStatusStore.get(), supabaseAvailabilityData.loadConfig()]);
  return { status, settings: config.settings };
}

async function CalendarStatusLine() {
  if (!(await isAdminSession())) return null;
  const data = await loadStatus().catch(() => null);
  if (!data) return null;
  const state = !data.settings.gigsCalendarId ? "notSet" : data.status.failureKind ? "lost" : "ok";
  return (
    <p className="text-sm text-text-secondary" data-testid="calendar-status">
      {adminT("calendarStatus.label")}:{" "}
      <span className={state === "ok" ? "text-text" : "font-semibold text-text underline decoration-accent-2 decoration-2 underline-offset-4"}>
        {adminT(`calendarStatus.${state}`)}
      </span>
    </p>
  );
}

async function BannerLoader() {
  if (!(await isAdminSession())) return null;
  const data = await loadStatus().catch(() => null);
  if (!data) return null;
  return (
    <CalendarBanner
      status={data.status}
      settings={data.settings}
      serviceAccountEmail={process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() ?? ""}
    />
  );
}

export default function PanelLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="border-b border-divider bg-surface p-4 md:w-64 md:shrink-0 md:border-r md:border-b-0">
        <p className="px-3 font-display text-xl">{adminT("title")}</p>
        <div className="mt-4">
          <AdminNav
            pendingCount={
              <Suspense fallback={null}>
                <PendingCount />
              </Suspense>
            }
            enquiryCount={
              <Suspense fallback={null}>
                <EnquiryCount />
              </Suspense>
            }
            reviewCount={
              <Suspense fallback={null}>
                <ReviewCount />
              </Suspense>
            }
          />
        </div>
        <div className="mt-6 space-y-4 px-3">
          <Suspense fallback={null}>
            <CalendarStatusLine />
          </Suspense>
          <SignOutButton />
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-10">
        <Suspense fallback={null}>
          <BannerLoader />
        </Suspense>
        {children}
      </main>
    </div>
  );
}
