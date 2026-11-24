// Photo processing for the gallery (plan sections 14 and 21), with sharp.
//
// 1. The type comes from the file's content: JPEG, PNG or WebP signatures, and
//    sharp must decode it as that same format. The name and the browser's
//    stated type are never trusted.
// 2. The photo is turned upright from its EXIF orientation, then written out
//    again WITHOUT any metadata: no EXIF (camera, time, GPS location), XMP,
//    IPTC, ICC profile or PNG text. sharp drops all of it unless asked to keep
//    it, and this code never asks. Colours are converted to sRGB.
// 3. It is resized so its longest side is at most 2000 px (never enlarged).
//
// Output keeps the input format. Animated images keep only their first frame.

import sharp from "sharp";
import { MAX_IMAGE_SIDE, sniffImageType, type ImageProcessResult } from "./gallery";

/**
 * Decompression-bomb guard: a small file can claim an enormous size. 100
 * megapixels covers every phone and camera photo in normal use (a 50 MP
 * photo is 8160 x 6120).
 */
export const MAX_INPUT_PIXELS = 100_000_000;

export async function processGalleryImage(bytes: Uint8Array): Promise<ImageProcessResult> {
  const format = sniffImageType(bytes);
  if (!format) return { ok: false, reason: "unsupported_type" };

  const options = { limitInputPixels: MAX_INPUT_PIXELS, animated: false } as const;
  try {
    const meta = await sharp(bytes, options).metadata();
    if (meta.format !== format) return { ok: false, reason: "unsupported_type" };

    let pipeline = sharp(bytes, options)
      .rotate()
      .resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: "inside", withoutEnlargement: true });
    if (format === "jpeg") pipeline = pipeline.jpeg({ quality: 85, mozjpeg: true });
    else if (format === "png") pipeline = pipeline.png({ compressionLevel: 9 });
    else pipeline = pipeline.webp({ quality: 85 });

    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return { ok: true, image: { bytes: new Uint8Array(data), width: info.width, height: info.height, format } };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/pixel limit/i.test(message)) return { ok: false, reason: "too_many_pixels" };
    return { ok: false, reason: "unreadable" };
  }
}
