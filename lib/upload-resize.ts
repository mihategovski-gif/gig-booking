// How the admin upload form shrinks a photo in the browser before sending it
// (milestone 12). Netlify accepts request bodies of only about 6 MB, and a
// binary body counts about a third bigger there, so a file must stay under
// about 4.5 MB. The browser therefore resizes every photo to at most 2000 px
// on its longest side and re-encodes it, trying lower quality and then
// smaller sizes until it fits UPLOAD_BUDGET_BYTES.
//
// The server still checks everything itself (type from the content, size
// limit, pixel limit), turns the photo upright, resizes and strips all
// metadata (lib/gallery-image.ts). This file has no I/O: the canvas work is
// in components/admin/prepare-photo.ts.

import type { ImageFormat } from "./image-type";

/** Longest side after resizing; the same as the server's MAX_IMAGE_SIDE. */
export const UPLOAD_MAX_SIDE = 2000;

/** Largest file the browser sends: 3.5 MB, well under Netlify's ~4.5 MB with room for the form around it. */
export const UPLOAD_BUDGET_BYTES = 3.5 * 1024 * 1024;

/** Netlify's limit on a file in a request body, for the tests: 6 MB / (4/3) for base64. */
export const HOST_BODY_LIMIT_BYTES = 4.5 * 1024 * 1024;

/** Each further try is this much smaller, down to MIN_SIDE. A 2000 px photo practically always fits at the first size. */
export const SHRINK_STEP = 0.75;
export const MIN_SIDE = 640;

export type UploadType = "image/jpeg" | "image/png" | "image/webp";
export interface Encoding {
  type: UploadType;
  /** 0 to 1 for JPEG and WebP; PNG is lossless. */
  quality?: number;
}

export type PrepareFailure = "unsupported_type" | "file_too_large" | "browser_failed";

export const EXTENSION: Record<UploadType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Width and height that fit inside max x max, keeping the shape and never enlarging. */
export function fitInside(width: number, height: number, max = UPLOAD_MAX_SIDE): { width: number; height: number } {
  if (!(width > 0 && height > 0)) throw new Error("Image has no size");
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Sizes to try, largest first: the 2000 px fit, then SHRINK_STEP smaller each time while the longest side stays at least MIN_SIDE. */
export function sizeSteps(width: number, height: number): { width: number; height: number }[] {
  const first = fitInside(width, height);
  const steps = [first];
  let longest = Math.max(first.width, first.height);
  while (longest * SHRINK_STEP >= MIN_SIDE) {
    longest = Math.round(longest * SHRINK_STEP);
    steps.push(fitInside(first.width, first.height, longest));
  }
  return steps;
}

/**
 * Encodings to try at each size, best first. JPEG stays JPEG. PNG stays PNG
 * when it fits, else becomes WebP (which keeps transparency). WebP stays WebP.
 * JPEG is a last resort only for images with no transparent pixels. Browsers
 * that cannot write WebP (they return PNG instead) skip those steps.
 */
export function encodingLadder(format: ImageFormat, opaque: boolean): Encoding[] {
  const jpeg: Encoding[] = [0.9, 0.82, 0.72, 0.6].map((quality) => ({ type: "image/jpeg", quality }));
  const webp: Encoding[] = [0.9, 0.8, 0.7].map((quality) => ({ type: "image/webp", quality }));
  const png: Encoding = { type: "image/png" };
  if (format === "jpeg") return jpeg;
  if (format === "png") return [png, ...webp, ...(opaque ? jpeg.slice(0, 2) : [])];
  return [...webp, ...(opaque ? jpeg.slice(0, 2) : []), png];
}
