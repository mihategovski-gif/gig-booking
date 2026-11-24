// /admin/gallery (plan sections 9.3 and 21): upload photos, add video links,
// captions in both languages, act, event type, order, publish or unpublish,
// delete (which also deletes the stored file). Help text: publish only photos
// the artist has the right to use, and ask before posting recognisable guests.
import type { Metadata } from "next";
import { Suspense } from "react";
import { GalleryManager } from "@/components/admin/gallery-manager";
import { alertText } from "@/components/admin/ui";
import { requireAdminPage } from "@/lib/admin-session";
import { adminT } from "@/lib/admin-view";
import { supabaseAvailabilityData } from "@/lib/availability-data";
import { GALLERY_EVENT_TYPES } from "@/lib/gallery";
import { adminGalleryJson } from "@/lib/gallery-api";
import { galleryPublicUrl, galleryService } from "@/lib/gallery-data";
import mk from "@/messages/mk.json";

export const metadata: Metadata = { title: adminT("gallery.title") };

export default function GalleryAdminPage() {
  return (
    <>
      <h1 className="font-display text-3xl">{adminT("gallery.heading")}</h1>
      <p className="mt-3 max-w-3xl text-text-secondary">{adminT("gallery.intro")}</p>
      <p role="note" className={`mt-4 max-w-3xl ${alertText}`} data-testid="gallery-rights">
        {adminT("gallery.rights")}
      </p>
      <Suspense fallback={<p className="mt-6 text-text-secondary">{adminT("common.loading")}</p>}>
        <Gallery />
      </Suspense>
    </>
  );
}

async function Gallery() {
  await requireAdminPage();
  const service = galleryService();
  const [items, limits, config] = await Promise.all([service.list(), service.limits(), supabaseAvailabilityData.loadConfig()]);
  const acts = [...config.acts].sort((a, b) => a.sortOrder - b.sortOrder).map((a) => ({ id: a.id, name: a.nameMk }));
  const eventTypes = GALLERY_EVENT_TYPES.map((key) => ({ id: key, name: mk.Gallery.eventTypes[key] }));
  return (
    <GalleryManager
      items={items.map((i) => adminGalleryJson(i, galleryPublicUrl))}
      acts={acts}
      eventTypes={eventTypes}
      maxMb={limits.maxMb}
      videoHosts={limits.videoHosts}
    />
  );
}
