// /admin/enquiries: "ask anyway" enquiries, newest first (plan sections 9.3
// and 23), with Mark answered, Close and Create gig.
import type { Metadata } from "next";
import { DateTime } from "luxon";
import { Suspense } from "react";
import { EnquiryCard } from "@/components/admin/enquiry-card";
import { requireAdminPage } from "@/lib/admin-session";
import { adminT, enquiryView } from "@/lib/admin-view";
import { supabaseAvailabilityData } from "@/lib/availability-data";
import { enquiryService } from "@/lib/enquiries-data";

export const metadata: Metadata = { title: adminT("enquiries.title") };

export default function EnquiriesPage() {
  return (
    <>
      <h1 className="font-display text-3xl">{adminT("enquiries.heading")}</h1>
      <p className="mt-3 max-w-3xl text-text-secondary">{adminT("enquiries.intro")}</p>
      <Suspense fallback={<p className="mt-6 text-text-secondary">{adminT("common.loading")}</p>}>
        <Enquiries />
      </Suspense>
    </>
  );
}

async function Enquiries() {
  await requireAdminPage();
  const [enquiries, config] = await Promise.all([enquiryService().list(), supabaseAvailabilityData.loadConfig()]);
  const zone = config.settings.timezone;
  const ctx = { zone, acts: config.acts };
  const acts = config.acts.filter((a) => a.isActive).map((a) => ({ id: a.id, name: a.nameMk }));
  const today = DateTime.utc().setZone(zone).toISODate()!;

  if (enquiries.length === 0) return <p className="mt-8 text-text-secondary">{adminT("enquiries.none")}</p>;
  return (
    <div className="mt-8 space-y-4">
      {enquiries.map((e) => (
        <EnquiryCard key={e.id} view={enquiryView(e, ctx)} acts={acts} zone={zone} today={today} />
      ))}
    </div>
  );
}
