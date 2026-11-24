// GET /api/admin/gallery: every item with the upload limit and the allowed
// video sites. POST /api/admin/gallery: add a video link (plan sections 8.2
// and 21). Admin session required.
import type { NextRequest } from "next/server";
import { adminRoute, jsonResponse, readJson } from "@/lib/admin-session";
import { handleAddVideo, handleListGallery } from "@/lib/gallery-api";
import { galleryPublicUrl, galleryService } from "@/lib/gallery-data";

const deps = () => ({ service: galleryService(), publicUrl: galleryPublicUrl });

export const GET = adminRoute(async () => {
  try {
    const { status, body } = await handleListGallery(deps());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin gallery: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});

export const POST = adminRoute(async (request: NextRequest) => {
  try {
    const { status, body } = await handleAddVideo(await readJson(request), deps());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin gallery add video: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
