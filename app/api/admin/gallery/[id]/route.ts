// PUT /api/admin/gallery/[id]: captions, act, event type, order, publish or
// unpublish, remove a video's poster. DELETE: the row, then its file (edge
// case 18). Plan sections 8.2 and 21. Admin session required.
import type { NextRequest } from "next/server";
import { adminRoute, jsonResponse, readJson } from "@/lib/admin-session";
import { handleDeleteGalleryItem, handleUpdateGalleryItem } from "@/lib/gallery-api";
import { galleryPublicUrl, galleryService } from "@/lib/gallery-data";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = adminRoute(async (request: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  try {
    const { status, body } = await handleUpdateGalleryItem(id, await readJson(request), { service: galleryService(), publicUrl: galleryPublicUrl });
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin gallery update: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});

export const DELETE = adminRoute(async (_request: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  try {
    const { status, body } = await handleDeleteGalleryItem(id, { service: galleryService() });
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin gallery delete: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
