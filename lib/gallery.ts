// Gallery of photos and videos (plan section 21), without I/O of its own.
//
// - Pure rules: which file types are accepted (from the bytes, never the
//   name), which video links are accepted and how they are embedded privately,
//   the "no published photo without both captions" rule, filters and the
//   public shape of an item.
// - The service: upload a photo, add a video, set a video's poster, edit,
//   publish, delete. The database, the storage bucket and the image processor
//   (lib/gallery-image.ts, sharp) are passed in.
//
// Edge case 18: the file is stored first and the row inserted second; if the
// insert fails, the file is deleted. Deleting an item removes the row first,
// then the file.

import { DateTime } from "luxon";
import type { Act, Settings, VideoHost } from "./types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type GalleryKind = "image" | "video";

/** One row of gallery_items. */
export interface GalleryItem {
  id: string;
  kind: GalleryKind;
  /** Path in the "gallery" bucket: the photo, or a video's optional poster. */
  imagePath: string | null;
  videoUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  captionMk: string;
  captionEn: string;
  eventType: string | null;
  actId: string | null;
  sortOrder: number;
  isPublished: boolean;
  createdAt: DateTime;
}

/**
 * Event types used as gallery filters (plan section 18 lists them as an open
 * decision). Stored as these keys; the labels in both languages are in the
 * message files (Gallery.eventTypes).
 */
export const GALLERY_EVENT_TYPES = ["wedding", "birthday", "corporate", "private_party", "restaurant", "club", "festival", "other"] as const;
export type GalleryEventType = (typeof GALLERY_EVENT_TYPES)[number];

export const CAPTION_MAX = 200;
/** Longest side of a stored photo, in pixels (section 21). */
export const MAX_IMAGE_SIDE = 2000;

export interface GalleryFields {
  captionMk: string;
  captionEn: string;
  actId: string | null;
  eventType: GalleryEventType | null;
  sortOrder: number;
  isPublished: boolean;
}

export type NewGalleryRow = GalleryFields & {
  kind: GalleryKind;
  imagePath: string | null;
  videoUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
};

export type GalleryPatch = Partial<GalleryFields> & {
  imagePath?: string | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
};

export interface GalleryStore {
  /** Every item, in display order (sort_order, then newest first). */
  list(): Promise<GalleryItem[]>;
  /** Published items only, in display order. */
  listPublished(): Promise<GalleryItem[]>;
  get(id: string): Promise<GalleryItem | null>;
  insert(row: NewGalleryRow): Promise<GalleryItem>;
  /** null when the row no longer exists. */
  update(id: string, patch: GalleryPatch): Promise<GalleryItem | null>;
  /** Deletes one row and returns it; null when it did not exist. */
  delete(id: string): Promise<GalleryItem | null>;
}

/** The public "gallery" bucket. Writes and deletes only ever happen on the server (section 14). */
export interface GalleryStorage {
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  remove(path: string): Promise<void>;
  publicUrl(path: string): string;
}

export type ImageFormat = "jpeg" | "png" | "webp";

export interface ProcessedImage {
  bytes: Uint8Array;
  width: number;
  height: number;
  format: ImageFormat;
}

export type ImageProcessResult =
  | { ok: true; image: ProcessedImage }
  | { ok: false; reason: "unsupported_type" | "unreadable" | "too_many_pixels" };

/** Checks the type from the content, strips metadata, resizes (lib/gallery-image.ts). */
export type ImageProcessor = (bytes: Uint8Array) => Promise<ImageProcessResult>;

export interface UploadedFile {
  bytes: Uint8Array;
}

export type GalleryError =
  | { ok: false; status: 400; error: "invalid_request"; fieldErrors: Record<string, string[]> }
  | { ok: false; status: 400; error: "captions_required" }
  | { ok: false; status: 400; error: "unreadable_image" | "too_many_pixels" }
  | { ok: false; status: 400; error: "not_a_video" }
  | { ok: false; status: 404; error: "not_found" }
  | { ok: false; status: 413; error: "file_too_large"; maxMb: number }
  | { ok: false; status: 415; error: "unsupported_type" };

export type GalleryResult = { ok: true; item: GalleryItem } | GalleryError;

// ---------------------------------------------------------------------------
// File type from the content (section 14: never from the name)
// ---------------------------------------------------------------------------

const startsWith = (b: Uint8Array, bytes: number[], at = 0) => bytes.every((x, i) => b[at + i] === x);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** JPEG, PNG or WebP by their signatures; null for anything else. */
export function sniffImageType(b: Uint8Array): ImageFormat | null {
  if (b.length >= 3 && startsWith(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (b.length >= 8 && startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (b.length >= 12 && startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8)) return "webp";
  return null;
}

export const IMAGE_CONTENT_TYPES: Record<ImageFormat, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const EXTENSIONS: Record<ImageFormat, string> = { jpeg: "jpg", png: "png", webp: "webp" };

/** A random file name in the bucket: 32 hex characters and the format's extension. */
export function randomImagePath(format: ImageFormat, randomHex: () => string): string {
  const name = randomHex();
  if (!/^[0-9a-f]{32}$/.test(name)) throw new Error("randomHex must return 32 hex characters");
  return `${name}.${EXTENSIONS[format]}`;
}

// ---------------------------------------------------------------------------
// Video links (sections 14 and 21)
// ---------------------------------------------------------------------------

export interface VideoRef {
  host: VideoHost;
  id: string;
  /** Vimeo's private-link hash (vimeo.com/<id>/<hash>), if any. */
  hash: string | null;
}

export type VideoParseResult =
  | { ok: true; video: VideoRef; url: string }
  | { ok: false; reason: "invalid" | "not_https" | "unknown_host" | "not_a_video" };

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtube-nocookie.com", "youtube-nocookie.com"]);
const VIMEO_HOSTS = new Set(["vimeo.com", "www.vimeo.com", "player.vimeo.com"]);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{1,12}$/;
const VIMEO_HASH = /^[0-9a-f]{6,20}$/i;

/** The canonical link stored in gallery_items.video_url. */
export function canonicalVideoUrl(v: VideoRef): string {
  if (v.host === "youtube") return `https://www.youtube.com/watch?v=${v.id}`;
  return v.hash ? `https://vimeo.com/${v.id}/${v.hash}` : `https://vimeo.com/${v.id}`;
}

/**
 * Recognises a YouTube or Vimeo video link. Only https, no user name or port.
 * Whether the host is allowed is checked separately (settings.videoHosts).
 */
export function parseVideoUrl(raw: string): VideoParseResult {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not_https" };
  if (url.username || url.password || url.port) return { ok: false, reason: "invalid" };
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);

  if (YOUTUBE_HOSTS.has(host)) {
    let id: string | null = null;
    if (host === "youtu.be") id = parts[0] ?? null;
    else if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (["embed", "shorts", "live", "v"].includes(parts[0] ?? "")) id = parts[1] ?? null;
    if (!id || !YOUTUBE_ID.test(id)) return { ok: false, reason: "not_a_video" };
    const video: VideoRef = { host: "youtube", id, hash: null };
    return { ok: true, video, url: canonicalVideoUrl(video) };
  }

  if (VIMEO_HOSTS.has(host)) {
    let id: string | null = null;
    let hash: string | null = null;
    if (host === "player.vimeo.com") {
      if (parts[0] === "video") id = parts[1] ?? null;
      hash = url.searchParams.get("h");
    } else {
      // vimeo.com/<id>, vimeo.com/<id>/<hash>, vimeo.com/channels/<name>/<id>, vimeo.com/groups/<name>/videos/<id>
      const at = parts.findIndex((p) => VIMEO_ID.test(p));
      if (at >= 0) {
        id = parts[at];
        const next = parts[at + 1];
        if (next && VIMEO_HASH.test(next)) hash = next;
      }
    }
    if (!id || !VIMEO_ID.test(id)) return { ok: false, reason: "not_a_video" };
    if (hash !== null && !VIMEO_HASH.test(hash)) hash = null;
    const video: VideoRef = { host: "vimeo", id, hash: hash ? hash.toLowerCase() : null };
    return { ok: true, video, url: canonicalVideoUrl(video) };
  }

  return { ok: false, reason: "unknown_host" };
}

/**
 * The embed address, on the privacy-friendly domain where the host has one:
 * youtube-nocookie.com for YouTube, Vimeo's player with "do not track". Only
 * loaded after the visitor presses play (section 14).
 */
export function embedUrl(v: VideoRef): string {
  if (v.host === "youtube") return `https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&rel=0`;
  const hash = v.hash ? `&h=${v.hash}` : "";
  return `https://player.vimeo.com/video/${v.id}?dnt=1&autoplay=1${hash}`;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

/** A photo cannot be published without a caption in both languages (section 21). */
export function captionsMissing(item: Pick<GalleryItem, "kind" | "isPublished" | "captionMk" | "captionEn">): boolean {
  return item.kind === "image" && item.isPublished && (item.captionMk.trim() === "" || item.captionEn.trim() === "");
}

/** Display order: sort_order (lowest first), then newest first. */
export function compareGalleryItems(a: GalleryItem, b: GalleryItem): number {
  return a.sortOrder - b.sortOrder || b.createdAt.toMillis() - a.createdAt.toMillis() || a.id.localeCompare(b.id);
}

export const maxUploadBytes = (settings: Pick<Settings, "galleryMaxUploadMb">) => settings.galleryMaxUploadMb * 1024 * 1024;

// ---------------------------------------------------------------------------
// Public shape (what visitors' browsers receive)
// ---------------------------------------------------------------------------

export interface PublicGalleryItem {
  id: string;
  kind: GalleryKind;
  /** Public URL of the photo, or the video's poster; null for a video without one. */
  src: string | null;
  width: number | null;
  height: number | null;
  /** In the page's language; also the alt text. May be empty for a video. */
  caption: string;
  actId: string | null;
  eventType: string | null;
  video: { host: VideoHost; embedUrl: string; watchUrl: string } | null;
}

/** Only what the public page needs: no unpublished items, no other language's caption, no storage paths. */
export function toPublicItem(item: GalleryItem, locale: "mk" | "en", publicUrl: (path: string) => string): PublicGalleryItem | null {
  if (!item.isPublished) return null;
  let video: PublicGalleryItem["video"] = null;
  if (item.kind === "video") {
    const parsed = item.videoUrl ? parseVideoUrl(item.videoUrl) : null;
    if (!parsed?.ok) return null;
    video = { host: parsed.video.host, embedUrl: embedUrl(parsed.video), watchUrl: parsed.url };
  }
  return {
    id: item.id,
    kind: item.kind,
    src: item.imagePath ? publicUrl(item.imagePath) : null,
    width: item.imageWidth,
    height: item.imageHeight,
    caption: (locale === "mk" ? item.captionMk : item.captionEn).trim(),
    actId: item.actId,
    eventType: item.eventType,
    video,
  };
}

/** Filter chips: only acts and event types that occur among the items (section 21), acts in settings order. */
export function galleryFilters(items: Pick<PublicGalleryItem, "actId" | "eventType">[], acts: Pick<Act, "id" | "sortOrder">[]) {
  const actIds = new Set(items.map((i) => i.actId).filter((a): a is string => !!a));
  const types = new Set(items.map((i) => i.eventType).filter((t): t is string => !!t));
  const known = GALLERY_EVENT_TYPES as readonly string[];
  return {
    acts: [...acts].sort((a, b) => a.sortOrder - b.sortOrder).map((a) => a.id).filter((id) => actIds.has(id)),
    eventTypes: [...types].sort((a, b) => {
      const ia = known.indexOf(a);
      const ib = known.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
    }),
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface GalleryService {
  list(): Promise<GalleryItem[]>;
  limits(): Promise<{ maxUploadBytes: number; maxMb: number; videoHosts: VideoHost[] }>;
  uploadPhoto(file: UploadedFile, fields: GalleryFields): Promise<GalleryResult>;
  addVideo(videoUrl: string, fields: GalleryFields): Promise<GalleryResult>;
  setPoster(videoId: string, file: UploadedFile): Promise<GalleryResult>;
  update(id: string, patch: Partial<GalleryFields> & { removePoster?: boolean }): Promise<GalleryResult>;
  remove(id: string): Promise<{ ok: true; fileRemoved: boolean } | { ok: false; status: 404; error: "not_found" }>;
}

export interface GalleryDeps {
  store: GalleryStore;
  storage: GalleryStorage;
  processImage: ImageProcessor;
  loadConfig: () => Promise<{ settings: Settings; acts: Act[] }>;
  /** 32 random hex characters (crypto.randomBytes(16)). */
  randomHex: () => string;
  /** Problems that do not fail the request (a file left behind). Never personal data. */
  log?: (message: string) => void;
}

export function createGalleryService(deps: GalleryDeps): GalleryService {
  const log = deps.log ?? ((m: string) => console.error(m));

  async function checkAct(actId: string | null): Promise<GalleryError | null> {
    if (actId === null) return null;
    const { acts } = await deps.loadConfig();
    if (acts.some((a) => a.id === actId)) return null;
    return { ok: false, status: 400, error: "invalid_request", fieldErrors: { actId: ["Unknown act"] } };
  }

  /** Size, then type and decoding; returns the processed image to store. */
  async function prepare(file: UploadedFile): Promise<{ ok: true; image: ProcessedImage } | GalleryError> {
    const { settings } = await deps.loadConfig();
    if (file.bytes.byteLength > maxUploadBytes(settings)) {
      return { ok: false, status: 413, error: "file_too_large", maxMb: settings.galleryMaxUploadMb };
    }
    const processed = await deps.processImage(file.bytes);
    if (!processed.ok) {
      if (processed.reason === "unsupported_type") return { ok: false, status: 415, error: "unsupported_type" };
      return { ok: false, status: 400, error: processed.reason === "too_many_pixels" ? "too_many_pixels" : "unreadable_image" };
    }
    return processed;
  }

  /** Stores the processed image under a new random name; returns its path. */
  async function store(image: ProcessedImage): Promise<string> {
    const path = randomImagePath(image.format, deps.randomHex);
    await deps.storage.upload(path, image.bytes, IMAGE_CONTENT_TYPES[image.format]);
    return path;
  }

  /** Deletes a file whose row is gone or never came to be. A failure is logged, never thrown. */
  async function discard(path: string, why: string): Promise<boolean> {
    try {
      await deps.storage.remove(path);
      return true;
    } catch (error) {
      log(`gallery: could not delete file ${path} (${why}): ${error instanceof Error ? error.message : "unknown error"}`);
      return false;
    }
  }

  return {
    list: () => deps.store.list(),

    async limits() {
      const { settings } = await deps.loadConfig();
      return { maxUploadBytes: maxUploadBytes(settings), maxMb: settings.galleryMaxUploadMb, videoHosts: settings.videoHosts };
    },

    async uploadPhoto(file, fields) {
      if (captionsMissing({ kind: "image", ...fields })) return { ok: false, status: 400, error: "captions_required" };
      const actProblem = await checkAct(fields.actId);
      if (actProblem) return actProblem;
      const prepared = await prepare(file);
      if (!prepared.ok) return prepared;

      // Edge case 18: the file first, then the row; if the row fails, the file goes.
      const path = await store(prepared.image);
      try {
        const item = await deps.store.insert({
          ...fields,
          kind: "image",
          imagePath: path,
          videoUrl: null,
          imageWidth: prepared.image.width,
          imageHeight: prepared.image.height,
        });
        return { ok: true, item };
      } catch (error) {
        await discard(path, "the row could not be saved");
        throw error;
      }
    },

    async addVideo(videoUrl, fields) {
      const parsed = parseVideoUrl(videoUrl);
      if (!parsed.ok) {
        return { ok: false, status: 400, error: "invalid_request", fieldErrors: { videoUrl: [parsed.reason] } };
      }
      const { settings } = await deps.loadConfig();
      if (!settings.videoHosts.includes(parsed.video.host)) {
        return { ok: false, status: 400, error: "invalid_request", fieldErrors: { videoUrl: ["host_not_allowed"] } };
      }
      const actProblem = await checkAct(fields.actId);
      if (actProblem) return actProblem;
      const item = await deps.store.insert({
        ...fields,
        kind: "video",
        imagePath: null,
        videoUrl: parsed.url,
        imageWidth: null,
        imageHeight: null,
      });
      return { ok: true, item };
    },

    async setPoster(videoId, file) {
      const current = await deps.store.get(videoId);
      if (!current) return { ok: false, status: 404, error: "not_found" };
      if (current.kind !== "video") return { ok: false, status: 400, error: "not_a_video" };
      const prepared = await prepare(file);
      if (!prepared.ok) return prepared;

      const path = await store(prepared.image);
      let item: GalleryItem | null;
      try {
        item = await deps.store.update(videoId, { imagePath: path, imageWidth: prepared.image.width, imageHeight: prepared.image.height });
      } catch (error) {
        await discard(path, "the row could not be saved");
        throw error;
      }
      if (!item) {
        await discard(path, "the video was deleted meanwhile");
        return { ok: false, status: 404, error: "not_found" };
      }
      // The row points at the new poster; the old file can go.
      if (current.imagePath && current.imagePath !== path) await discard(current.imagePath, "replaced poster");
      return { ok: true, item };
    },

    async update(id, patch) {
      const current = await deps.store.get(id);
      if (!current) return { ok: false, status: 404, error: "not_found" };
      const { removePoster, ...given } = patch;
      const fields = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Partial<GalleryFields>;
      if (captionsMissing({ ...current, ...fields })) return { ok: false, status: 400, error: "captions_required" };
      if (fields.actId !== undefined) {
        const actProblem = await checkAct(fields.actId);
        if (actProblem) return actProblem;
      }
      const dropPoster = removePoster === true && current.kind === "video" && current.imagePath !== null;
      const item = await deps.store.update(id, dropPoster ? { ...fields, imagePath: null, imageWidth: null, imageHeight: null } : fields);
      if (!item) return { ok: false, status: 404, error: "not_found" };
      // Row first, then the file (as for delete).
      if (dropPoster) await discard(current.imagePath!, "poster removed");
      return { ok: true, item };
    },

    async remove(id) {
      // Edge case 18: the row first, then the file.
      const deleted = await deps.store.delete(id);
      if (!deleted) return { ok: false, status: 404, error: "not_found" };
      const fileRemoved = deleted.imagePath ? await discard(deleted.imagePath, "item deleted") : true;
      return { ok: true, fileRemoved };
    },
  };
}
