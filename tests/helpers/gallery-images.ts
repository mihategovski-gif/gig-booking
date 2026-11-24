// Generated test images for the gallery tests (unit and end-to-end), and small
// readers that show what metadata a file carries. Nothing here is a real photo.
import { crc32 } from "node:zlib";
import sharp from "sharp";

/** Skopje, written into the test photo's EXIF GPS block and its XMP. */
export const TEST_GPS = { lat: "41/1 59/1 4/1", lon: "21/1 25/1 52/1", xmp: "41,59.07N" };
export const TEST_CAMERA = "GalleryTestCam";

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="${TEST_GPS.xmp}" exif:GPSLongitude="21,25.87E"/></rdf:RDF></x:xmpmeta>`;

const exif = {
  IFD0: { Make: TEST_CAMERA, Model: "X1", Copyright: "Gallery test owner" },
  IFD3: { GPSLatitudeRef: "N", GPSLatitude: TEST_GPS.lat, GPSLongitudeRef: "E", GPSLongitude: TEST_GPS.lon },
};

/** A coloured gradient, so the encoders have something to compress. */
function canvas(width: number, height: number) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      data[i] = (x * 255) / width;
      data[i + 1] = (y * 255) / height;
      data[i + 2] = 120;
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}

/** 3000 x 2000 JPEG with camera details and GPS location in EXIF, and GPS in XMP. */
export async function jpegWithLocation(width = 3000, height = 2000): Promise<Buffer> {
  return canvas(width, height).withExif(exif).withXmp(XMP).jpeg({ quality: 80 }).toBuffer();
}

/**
 * A camera-sized photo of just under 8 MB (the default upload limit): 6000 x
 * 4000 pixels of gradient with grain, stored sideways (EXIF orientation 6, so
 * 4000 x 6000 when upright), with camera details and GPS location in EXIF.
 * The JPEG quality is the highest that stays at or under `maxMb`.
 */
export async function eightMbPhoto(maxMb = 8): Promise<Buffer> {
  const width = 6000;
  const height = 4000;
  const data = Buffer.alloc(width * height * 3);
  let seed = 2024;
  const clamp = (v: number) => Math.max(0, Math.min(255, v));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const grain = ((seed >> 16) % 48) - 24;
      const i = (y * width + x) * 3;
      data[i] = clamp((x * 255) / width + grain);
      data[i + 1] = clamp((y * 255) / height + grain);
      data[i + 2] = clamp(120 + grain);
    }
  }
  const encode = (quality: number) =>
    sharp(data, { raw: { width, height, channels: 3 } })
      .withExif(exif)
      .withMetadata({ orientation: 6 })
      .jpeg({ quality })
      .toBuffer();
  let best: Buffer | null = null;
  for (let quality = 80; quality <= 95; quality++) {
    const b = await encode(quality);
    if (b.length > maxMb * 1024 * 1024) break;
    best = b;
  }
  if (!best) throw new Error("Could not make a photo under the limit");
  return best;
}

/** A file that starts like a JPEG but is not an image: passes the type check, cannot be decoded. */
export function brokenJpeg(): Buffer {
  const body = Buffer.alloc(200_000);
  let seed = 7;
  for (let i = 0; i < body.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    body[i] = seed >> 16;
  }
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), body]);
}

/** A JPEG stored sideways: 400 x 200 pixels with EXIF orientation 6 (turn 90° clockwise to view). */
export async function sidewaysJpeg(): Promise<Buffer> {
  return canvas(400, 200).withMetadata({ orientation: 6 }).jpeg().toBuffer();
}

/** PNG with a tEXt chunk naming a place, added by hand (sharp never writes one). */
export async function pngWithText(width = 2400, height = 1200): Promise<Buffer> {
  const png = await canvas(width, height).png().toBuffer();
  const data = Buffer.from(`Location\0${TEST_GPS.xmp} Skopje`, "latin1");
  const type = Buffer.from("tEXt", "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0);
  const ihdrEnd = 8 + 25; // signature + IHDR chunk
  return Buffer.concat([png.subarray(0, ihdrEnd), length, type, data, crc, png.subarray(ihdrEnd)]);
}

export async function webpWithLocation(): Promise<Buffer> {
  return canvas(1600, 900).withExif(exif).webp().toBuffer();
}

/** A valid PNG over `mb` megabytes: random noise does not compress. */
export async function noisePng(mb = 9): Promise<Buffer> {
  const side = Math.ceil(Math.sqrt((mb * 1024 * 1024) / 3)) + 16;
  const data = Buffer.alloc(side * side * 3);
  let seed = 12345;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = seed >> 16;
  }
  return sharp(data, { raw: { width: side, height: side, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
}

export async function gif(): Promise<Buffer> {
  return canvas(200, 100).gif().toBuffer();
}

export const textFile = () => Buffer.from("This is not a photo, whatever its name says.\n".repeat(20));

/** A PDF header followed by text: the start of a document, not an image. */
export const pdfFile = () => Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

/** The APPn segments of a JPEG (APP1 holds EXIF and XMP, APP13 IPTC, APP2 ICC). */
export function jpegAppSegments(b: Uint8Array): { marker: number; head: string }[] {
  const out: { marker: number; head: string }[] = [];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    if (marker === 0xda || marker === 0xd9) break; // start of scan / end of image
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker >= 0xe0 && marker <= 0xef) out.push({ marker, head: Buffer.from(b.subarray(i + 4, i + 4 + 30)).toString("latin1") });
    i += 2 + len;
  }
  return out;
}

/** Whether an EXIF block (as from sharp's metadata().exif) points to a GPS block (tag 0x8825). */
export function exifHasGps(exifBlock: Uint8Array | undefined): boolean {
  if (!exifBlock) return false;
  const b = Buffer.from(exifBlock);
  const tiff = b.subarray(0, 6).toString("latin1") === "Exif\0\0" ? 6 : 0;
  const le = b.subarray(tiff, tiff + 2).toString("latin1") === "II";
  const u16 = (o: number) => (le ? b.readUInt16LE(tiff + o) : b.readUInt16BE(tiff + o));
  const u32 = (o: number) => (le ? b.readUInt32LE(tiff + o) : b.readUInt32BE(tiff + o));
  const ifd0 = u32(4);
  const count = u16(ifd0);
  for (let n = 0; n < count; n++) if (u16(ifd0 + 2 + n * 12) === 0x8825) return true;
  return false;
}

/** PNG chunk types in order. */
export function pngChunks(b: Uint8Array): string[] {
  const buf = Buffer.from(b);
  const out: string[] = [];
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i);
    out.push(buf.subarray(i + 4, i + 8).toString("latin1"));
    i += 12 + len;
  }
  return out;
}

/** Everything a file says about itself, as far as sharp can read it. */
export async function metadataOf(b: Uint8Array) {
  const m = await sharp(b).metadata();
  return { format: m.format, width: m.width, height: m.height, exif: m.exif, xmp: m.xmp, iptc: m.iptc, icc: m.icc, orientation: m.orientation, comments: m.comments };
}
