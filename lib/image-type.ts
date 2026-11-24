// The photo types the gallery accepts, recognised from the file's first bytes
// (plan section 14: never from the name). No dependencies, so the admin upload
// form in the browser and the server use the same check.

export type ImageFormat = "jpeg" | "png" | "webp";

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
