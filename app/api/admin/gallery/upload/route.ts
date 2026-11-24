// POST /api/admin/gallery/upload (multipart/form-data): a new photo, or a
// video's poster (plan sections 8.2, 14 and 21). The type is checked from the
// content, the size against the limit in Settings, metadata is stripped and
// the photo resized before it is stored under a random name. Admin session
// required.
import type { NextRequest } from "next/server";
import { adminRoute, jsonResponse } from "@/lib/admin-session";
import { handleGalleryUpload } from "@/lib/gallery-api";
import { galleryPublicUrl, galleryService } from "@/lib/gallery-data";

export const POST = adminRoute(async (request: NextRequest) => {
  const length = Number(request.headers.get("content-length"));
  try {
    const { status, body } = await handleGalleryUpload(
      { contentLength: Number.isFinite(length) && length > 0 ? length : null, readForm: () => request.formData() },
      { service: galleryService(), publicUrl: galleryPublicUrl },
    );
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin gallery upload: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
