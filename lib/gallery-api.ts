// The /api/admin/gallery handlers (plan sections 8.2 and 21) without Next.js:
// input checks (Zod), calls into the gallery service, response shaping. The
// routes wrap these in the admin session check.
//
//   GET    /api/admin/gallery           every item, with the upload limit and allowed video sites
//   POST   /api/admin/gallery           add a video link (JSON)
//   PUT    /api/admin/gallery/[id]      edit captions, act, event type, order, publish; remove a video's poster
//   DELETE /api/admin/gallery/[id]      delete the row, then its file
//   POST   /api/admin/gallery/upload    multipart: a new photo, or a video's poster (videoId)

import { z } from "zod";
import type { ApiResult } from "./availability-api";
import { CAPTION_MAX, GALLERY_EVENT_TYPES, type GalleryItem, type GalleryResult, type GalleryService } from "./gallery";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Room for the multipart envelope and the text fields around the file. */
export const MULTIPART_OVERHEAD = 64 * 1024;

const caption = z.string().trim().max(CAPTION_MAX, `At most ${CAPTION_MAX} characters`);
const actId = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, "Unknown act")
  .nullable();
const eventType = z.enum(GALLERY_EVENT_TYPES).nullable();
const sortOrder = z.number().int("Must be a whole number").min(-9999).max(9999);

export const galleryFieldsSchema = z.object({
  captionMk: caption.default(""),
  captionEn: caption.default(""),
  actId: actId.default(null),
  eventType: eventType.default(null),
  sortOrder: sortOrder.default(0),
  isPublished: z.boolean().default(false),
});

export const addVideoSchema = galleryFieldsSchema.extend({ videoUrl: z.string().trim().min(1, "Required").max(500) });

export const galleryPatchSchema = z.object({
  captionMk: caption.optional(),
  captionEn: caption.optional(),
  actId: actId.optional(),
  eventType: eventType.optional(),
  sortOrder: sortOrder.optional(),
  isPublished: z.boolean().optional(),
  removePoster: z.boolean().optional(),
});

const iso = (dt: { toUTC(): { toISO(o: { suppressMilliseconds: boolean }): string | null } }) => dt.toUTC().toISO({ suppressMilliseconds: true });

/** An item as admin receives it, with the public URL of its file. */
export function adminGalleryJson(item: GalleryItem, publicUrl: (path: string) => string) {
  return {
    id: item.id,
    kind: item.kind,
    imageUrl: item.imagePath ? publicUrl(item.imagePath) : null,
    imagePath: item.imagePath,
    videoUrl: item.videoUrl,
    width: item.imageWidth,
    height: item.imageHeight,
    captionMk: item.captionMk,
    captionEn: item.captionEn,
    actId: item.actId,
    eventType: item.eventType,
    sortOrder: item.sortOrder,
    isPublished: item.isPublished,
    createdAt: iso(item.createdAt),
  };
}

export type AdminGalleryJson = ReturnType<typeof adminGalleryJson>;

function invalid(error: z.ZodError): ApiResult {
  return { status: 400, body: { error: "invalid_request", fieldErrors: z.flattenError(error).fieldErrors } };
}

function respond(result: GalleryResult, okStatus: number, publicUrl: (path: string) => string): ApiResult {
  if (result.ok) return { status: okStatus, body: { item: adminGalleryJson(result.item, publicUrl) } };
  const body: Record<string, unknown> = { ...result };
  delete body.ok;
  delete body.status;
  return { status: result.status, body };
}

type Deps = { service: GalleryService; publicUrl: (path: string) => string };

export async function handleListGallery(deps: Deps): Promise<ApiResult> {
  const [items, limits] = await Promise.all([deps.service.list(), deps.service.limits()]);
  return {
    status: 200,
    body: { items: items.map((i) => adminGalleryJson(i, deps.publicUrl)), maxMb: limits.maxMb, videoHosts: limits.videoHosts },
  };
}

export async function handleAddVideo(body: unknown, deps: Deps): Promise<ApiResult> {
  const p = addVideoSchema.safeParse(body ?? {});
  if (!p.success) return invalid(p.error);
  const { videoUrl, ...fields } = p.data;
  return respond(await deps.service.addVideo(videoUrl, fields), 201, deps.publicUrl);
}

export async function handleUpdateGalleryItem(id: string, body: unknown, deps: Deps): Promise<ApiResult> {
  if (!UUID.test(id)) return { status: 404, body: { error: "not_found" } };
  const p = galleryPatchSchema.safeParse(body ?? {});
  if (!p.success) return invalid(p.error);
  return respond(await deps.service.update(id, p.data), 200, deps.publicUrl);
}

export async function handleDeleteGalleryItem(id: string, deps: Pick<Deps, "service">): Promise<ApiResult> {
  if (!UUID.test(id)) return { status: 404, body: { error: "not_found" } };
  const result = await deps.service.remove(id);
  if (!result.ok) return { status: 404, body: { error: "not_found" } };
  return { status: 200, body: { ok: true, fileRemoved: result.fileRemoved } };
}

/** Text fields of the upload form: "" means "not given". */
function formFields(form: FormData) {
  const text = (name: string) => {
    const v = form.get(name);
    return typeof v === "string" ? v : undefined;
  };
  const orNull = (v: string | undefined) => (v === undefined || v.trim() === "" ? null : v.trim());
  const order = text("sortOrder");
  return {
    captionMk: text("captionMk") ?? "",
    captionEn: text("captionEn") ?? "",
    actId: orNull(text("actId")),
    eventType: orNull(text("eventType")),
    sortOrder: order === undefined || order.trim() === "" ? 0 : Number(order),
    isPublished: text("isPublished") === "true",
  };
}

/**
 * POST /api/admin/gallery/upload (multipart/form-data). Field `file` is the
 * image. With `videoId` it becomes that video's poster; otherwise it is a new
 * photo with the fields of galleryFieldsSchema. A body clearly over the limit
 * is refused from its Content-Length before it is read.
 *
 * 201 { item }; 400 invalid_request, captions_required, unreadable_image,
 * too_many_pixels, not_a_video; 404; 413 file_too_large { maxMb }; 415
 * unsupported_type.
 */
export async function handleGalleryUpload(
  input: { contentLength: number | null; readForm: () => Promise<FormData> },
  deps: Deps,
): Promise<ApiResult> {
  const limits = await deps.service.limits();
  if (input.contentLength !== null && input.contentLength > limits.maxUploadBytes + MULTIPART_OVERHEAD) {
    return { status: 413, body: { error: "file_too_large", maxMb: limits.maxMb } };
  }

  let form: FormData;
  try {
    form = await input.readForm();
  } catch {
    return { status: 400, body: { error: "invalid_request", fieldErrors: { file: ["Send multipart/form-data with a file"] } } };
  }
  const file = form.get("file");
  if (file === null || typeof file === "string") {
    return { status: 400, body: { error: "invalid_request", fieldErrors: { file: ["Required"] } } };
  }
  if (file.size === 0) return { status: 400, body: { error: "invalid_request", fieldErrors: { file: ["The file is empty"] } } };
  if (file.size > limits.maxUploadBytes) return { status: 413, body: { error: "file_too_large", maxMb: limits.maxMb } };
  const upload = { bytes: new Uint8Array(await file.arrayBuffer()) };

  const videoId = form.get("videoId");
  if (typeof videoId === "string" && videoId !== "") {
    if (!UUID.test(videoId)) return { status: 404, body: { error: "not_found" } };
    return respond(await deps.service.setPoster(videoId, upload), 201, deps.publicUrl);
  }

  const p = galleryFieldsSchema.safeParse(formFields(form));
  if (!p.success) return invalid(p.error);
  return respond(await deps.service.uploadPhoto(upload, p.data), 201, deps.publicUrl);
}
