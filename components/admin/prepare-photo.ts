// Browser side of the photo upload (milestone 12): before a photo or video
// poster is sent, the browser checks its type from the first bytes and its
// size against the limit in Settings, then draws it upright on a canvas of at
// most 2000 px and re-encodes it so the request stays well under Netlify's
// body limit. Re-encoding through a canvas also leaves out every piece of
// metadata (EXIF, GPS, XMP). The server checks and strips everything again.
//
// What to try is decided in lib/upload-resize.ts; this file only does the
// canvas work. Any failure (an image the browser cannot decode, no canvas
// support, out of memory) is reported as "browser_failed" and nothing is sent.

import { sniffImageType } from "@/lib/image-type";
import { encodingLadder, EXTENSION, sizeSteps, UPLOAD_BUDGET_BYTES, type PrepareFailure, type UploadType } from "@/lib/upload-resize";

export type PreparedPhoto = { ok: true; file: File } | { ok: false; reason: PrepareFailure };

function toBlob(canvas: HTMLCanvasElement, type: UploadType, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** Whether every pixel is fully opaque (then JPEG loses nothing visible). */
function isOpaque(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  return true;
}

export async function preparePhoto(file: File, maxBytes: number): Promise<PreparedPhoto> {
  if (file.size > maxBytes) return { ok: false, reason: "file_too_large" };
  const format = sniffImageType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!format) return { ok: false, reason: "unsupported_type" };

  let bitmap: ImageBitmap | null = null;
  try {
    if (typeof createImageBitmap !== "function") return { ok: false, reason: "browser_failed" };
    // Turned upright from the EXIF orientation, as the server would.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    for (const size of sizeSteps(bitmap.width, bitmap.height)) {
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { ok: false, reason: "browser_failed" };
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, size.width, size.height);
      const opaque = format === "jpeg" || isOpaque(ctx, size.width, size.height);
      for (const encoding of encodingLadder(format, opaque)) {
        const blob = await toBlob(canvas, encoding.type, encoding.quality);
        // A browser that cannot write this type silently returns PNG: skip it.
        if (!blob || blob.type !== encoding.type) continue;
        if (blob.size <= UPLOAD_BUDGET_BYTES) {
          return { ok: true, file: new File([blob], `photo.${EXTENSION[encoding.type]}`, { type: encoding.type }) };
        }
      }
      canvas.width = canvas.height = 0; // free the memory before the next try
    }
    return { ok: false, reason: "browser_failed" };
  } catch {
    return { ok: false, reason: "browser_failed" };
  } finally {
    bitmap?.close();
  }
}
