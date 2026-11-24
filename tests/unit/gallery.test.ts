// Gallery (plan sections 14 and 21) without a database: file types from the
// content, metadata stripping and resizing with the real image processor
// (sharp), video links and their private embeds, the captions rule, the
// public shape and filters, and the service with a fake bucket and table,
// including edge case 18 (a failed insert leaves no file; delete removes the
// row, then the file). The database side is in tests/integration/gallery.test.ts.
import { crc32, deflateSync } from "node:zlib";
import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import {
  captionsMissing,
  createGalleryService,
  embedUrl,
  galleryFilters,
  parseVideoUrl,
  sniffImageType,
  toPublicItem,
  type GalleryFields,
  type GalleryItem,
  type GalleryPatch,
  type GalleryStorage,
  type GalleryStore,
  type NewGalleryRow,
} from "@/lib/gallery";
import { handleAddVideo, handleGalleryUpload, handleUpdateGalleryItem, MULTIPART_OVERHEAD } from "@/lib/gallery-api";
import { MAX_INPUT_PIXELS, processGalleryImage } from "@/lib/gallery-image";
import type { Act, Settings } from "@/lib/types";
import {
  TEST_CAMERA,
  TEST_GPS,
  exifHasGps,
  gif,
  jpegAppSegments,
  jpegWithLocation,
  metadataOf,
  noisePng,
  pdfFile,
  pngChunks,
  pngWithText,
  sidewaysJpeg,
  textFile,
  webpWithLocation,
} from "../helpers/gallery-images";

const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(s);

// ---------------------------------------------------------------------------
// File type from the content
// ---------------------------------------------------------------------------

describe("sniffImageType: the type comes from the bytes, never the name", () => {
  it("recognises JPEG, PNG and WebP", async () => {
    expect(sniffImageType(await jpegWithLocation(40, 30))).toBe("jpeg");
    expect(sniffImageType(await pngWithText(40, 30))).toBe("png");
    expect(sniffImageType(await webpWithLocation())).toBe("webp");
  });

  it("refuses GIF, PDF, text and empty files", async () => {
    expect(sniffImageType(await gif())).toBeNull();
    expect(sniffImageType(pdfFile())).toBeNull();
    expect(sniffImageType(textFile())).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
    // "RIFF....WAVE" is a sound file, not WebP.
    expect(sniffImageType(Buffer.from("RIFF\0\0\0\0WAVEfmt "))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The real image processor (sharp)
// ---------------------------------------------------------------------------

describe("processGalleryImage: strips metadata including location, resizes, keeps the format", () => {
  it("a JPEG with GPS in EXIF and XMP comes out with no metadata at all, at most 2000 px", async () => {
    const input = await jpegWithLocation();
    const before = await metadataOf(input);
    // The test photo really does carry the location and the camera.
    expect(exifHasGps(before.exif)).toBe(true);
    expect(has(input, TEST_CAMERA)).toBe(true);
    expect(has(input, TEST_GPS.xmp)).toBe(true);
    expect(jpegAppSegments(input).some((s) => s.head.startsWith("Exif"))).toBe(true);

    const r = await processGalleryImage(input);
    if (!r.ok) throw new Error(r.reason);
    const out = r.image.bytes;
    const after = await metadataOf(out);
    expect(after).toMatchObject({ format: "jpeg", width: 2000, height: 1333 });
    expect(r.image).toMatchObject({ format: "jpeg", width: 2000, height: 1333 });
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.icc).toBeUndefined();
    // No EXIF/XMP (APP1), IPTC (APP13) or ICC (APP2) segment, and no trace of the values.
    expect(jpegAppSegments(out).filter((s) => s.marker !== 0xe0)).toEqual([]);
    expect(has(out, TEST_CAMERA)).toBe(false);
    expect(has(out, TEST_GPS.xmp)).toBe(false);
    expect(has(out, "GPS")).toBe(false);
  });

  it("turns a sideways photo upright from its EXIF orientation, then drops the tag", async () => {
    const input = await sidewaysJpeg();
    expect((await metadataOf(input)).orientation).toBe(6);
    const r = await processGalleryImage(input);
    if (!r.ok) throw new Error(r.reason);
    expect(r.image).toMatchObject({ width: 200, height: 400 });
    expect((await metadataOf(r.image.bytes)).orientation).toBeUndefined();
  });

  it("a PNG loses its text chunks and is resized; a WebP loses its EXIF", async () => {
    const png = await pngWithText();
    expect(pngChunks(png)).toContain("tEXt");
    const p = await processGalleryImage(png);
    if (!p.ok) throw new Error(p.reason);
    expect(p.image).toMatchObject({ format: "png", width: 2000, height: 1000 });
    // Only image data remain (pHYs is the pixel density, not personal data): no tEXt, iTXt, zTXt, eXIf or iCCP.
    expect(pngChunks(p.image.bytes).filter((c) => !["IHDR", "IDAT", "IEND", "PLTE", "tRNS", "pHYs"].includes(c))).toEqual([]);
    expect(has(p.image.bytes, "Skopje")).toBe(false);

    const webp = await webpWithLocation();
    expect(exifHasGps((await metadataOf(webp)).exif)).toBe(true);
    const w = await processGalleryImage(webp);
    if (!w.ok) throw new Error(w.reason);
    expect(w.image).toMatchObject({ format: "webp", width: 1600, height: 900 });
    const after = await metadataOf(w.image.bytes);
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(has(w.image.bytes, "EXIF")).toBe(false);
  });

  it("small photos are not enlarged", async () => {
    const r = await processGalleryImage(await jpegWithLocation(800, 600));
    if (!r.ok) throw new Error(r.reason);
    expect(r.image).toMatchObject({ width: 800, height: 600 });
  });

  it("refuses the wrong types, whatever the file is called", async () => {
    for (const bytes of [await gif(), pdfFile(), textFile()]) {
      expect(await processGalleryImage(bytes)).toEqual({ ok: false, reason: "unsupported_type" });
    }
  });

  it("refuses a broken image and an image with too many pixels", async () => {
    const jpeg = await jpegWithLocation(400, 300);
    expect(await processGalleryImage(jpeg.subarray(0, 300))).toEqual({ ok: false, reason: "unreadable" });

    // A tiny PNG that claims 20,000 x 20,000 pixels (decompression bomb).
    const side = 20_000;
    expect(side * side).toBeGreaterThan(MAX_INPUT_PIXELS);
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
      return Buffer.concat([len, Buffer.from(type), data, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(side, 0);
    ihdr.writeUInt32BE(side, 4);
    ihdr[8] = 1; // bit depth 1
    ihdr[9] = 0; // greyscale
    const rows = Buffer.alloc(side * (1 + side / 8));
    const bomb = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(rows)),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    expect(bomb.length).toBeLessThan(200_000);
    expect(await processGalleryImage(bomb)).toEqual({ ok: false, reason: "too_many_pixels" });
  });
});

// ---------------------------------------------------------------------------
// Video links
// ---------------------------------------------------------------------------

describe("video links: https, YouTube or Vimeo, embedded privately", () => {
  it.each([
    ["https://www.youtube.com/watch?v=aqz-KE-bpKQ", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"],
    ["https://youtube.com/watch?v=aqz-KE-bpKQ&t=30s", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"],
    ["https://m.youtube.com/watch?v=aqz-KE-bpKQ", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"],
    ["https://youtu.be/aqz-KE-bpKQ?si=abc", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"],
    ["https://www.youtube.com/shorts/aqz-KE-bpKQ", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"],
    ["https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ", "https://www.youtube.com/watch?v=aqz-KE-bpKQ"],
    ["https://vimeo.com/76979871", "https://vimeo.com/76979871"],
    ["https://vimeo.com/76979871/8272103f6e", "https://vimeo.com/76979871/8272103f6e"],
    ["https://vimeo.com/channels/staffpicks/76979871", "https://vimeo.com/76979871"],
    ["https://player.vimeo.com/video/76979871?h=8272103f6e", "https://vimeo.com/76979871/8272103f6e"],
  ])("%s is stored as %s", (input, stored) => {
    const r = parseVideoUrl(input);
    expect(r.ok && r.url).toBe(stored);
  });

  it.each([
    ["http://www.youtube.com/watch?v=aqz-KE-bpKQ", "not_https"],
    ["https://example.com/video.mp4", "unknown_host"],
    ["https://www.youtube.com.evil.example/watch?v=aqz-KE-bpKQ", "unknown_host"],
    ["https://www.youtube.com/channel/UC123", "not_a_video"],
    ["https://www.youtube.com/watch?v=short", "not_a_video"],
    ["https://vimeo.com/about", "not_a_video"],
    ["https://user:pw@www.youtube.com/watch?v=aqz-KE-bpKQ", "invalid"],
    ["javascript:alert(1)", "not_https"],
    ["not a link", "invalid"],
  ])("%s is refused (%s)", (input, reason) => {
    expect(parseVideoUrl(input)).toEqual({ ok: false, reason });
  });

  it("embeds YouTube from youtube-nocookie.com and Vimeo with do-not-track", () => {
    expect(embedUrl({ host: "youtube", id: "aqz-KE-bpKQ", hash: null })).toBe("https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ?autoplay=1&rel=0");
    expect(embedUrl({ host: "vimeo", id: "76979871", hash: null })).toBe("https://player.vimeo.com/video/76979871?dnt=1&autoplay=1");
    expect(embedUrl({ host: "vimeo", id: "76979871", hash: "8272103f6e" })).toBe("https://player.vimeo.com/video/76979871?dnt=1&autoplay=1&h=8272103f6e");
  });
});

// ---------------------------------------------------------------------------
// Public shape and filters
// ---------------------------------------------------------------------------

let seq = 0;
function item(overrides: Partial<GalleryItem> = {}): GalleryItem {
  seq++;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    kind: "image",
    imagePath: `${"a".repeat(31)}${seq % 10}.jpg`,
    videoUrl: null,
    imageWidth: 2000,
    imageHeight: 1333,
    captionMk: "Свадба на езерото",
    captionEn: "Wedding by the lake",
    eventType: "wedding",
    actId: "dj",
    sortOrder: 0,
    isPublished: true,
    createdAt: DateTime.utc(2026, 11, 1).plus({ minutes: seq }),
    ...overrides,
  };
}

const url = (p: string) => `https://proj.supabase.test/storage/v1/object/public/gallery/${p}`;

describe("public items and filters", () => {
  it("gives the page's caption, the public URL and the private embed; never unpublished items", () => {
    const photo = item();
    expect(toPublicItem(photo, "mk", url)).toMatchObject({ caption: "Свадба на езерото", src: url(photo.imagePath!), width: 2000, video: null });
    expect(toPublicItem(photo, "en", url)?.caption).toBe("Wedding by the lake");
    expect(toPublicItem(item({ isPublished: false }), "en", url)).toBeNull();
    const video = toPublicItem(item({ kind: "video", imagePath: null, imageWidth: null, imageHeight: null, videoUrl: "https://www.youtube.com/watch?v=aqz-KE-bpKQ" }), "en", url);
    expect(video).toMatchObject({ src: null, video: { host: "youtube", embedUrl: "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ?autoplay=1&rel=0" } });
    expect(JSON.stringify(video)).not.toContain("captionMk");
  });

  it("offers only acts and event types that occur, acts in settings order", () => {
    const acts = [
      { id: "piano", sortOrder: 2 },
      { id: "dj", sortOrder: 1 },
      { id: "sax", sortOrder: 3 },
    ];
    const items = [
      { actId: "piano", eventType: "club" },
      { actId: "dj", eventType: "wedding" },
      { actId: null, eventType: null },
      { actId: "piano", eventType: "wedding" },
    ];
    expect(galleryFilters(items, acts)).toEqual({ acts: ["dj", "piano"], eventTypes: ["wedding", "club"] });
    expect(galleryFilters([], acts)).toEqual({ acts: [], eventTypes: [] });
  });

  it("a photo cannot be published without both captions; a video can", () => {
    expect(captionsMissing({ kind: "image", isPublished: true, captionMk: "Свадба", captionEn: " " })).toBe(true);
    expect(captionsMissing({ kind: "image", isPublished: false, captionMk: "", captionEn: "" })).toBe(false);
    expect(captionsMissing({ kind: "video", isPublished: true, captionMk: "", captionEn: "" })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The service, with a fake table and bucket
// ---------------------------------------------------------------------------

function fakes(options: { failInsert?: boolean; failUpdate?: boolean; failRemove?: boolean } = {}) {
  const rows = new Map<string, GalleryItem>();
  const files = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const events: string[] = [];
  let n = 0;
  const store: GalleryStore = {
    async list() {
      return [...rows.values()];
    },
    async listPublished() {
      return [...rows.values()].filter((r) => r.isPublished);
    },
    async get(id) {
      return rows.get(id) ?? null;
    },
    async insert(row: NewGalleryRow) {
      events.push("insert");
      if (options.failInsert) throw new Error("insert failed (test)");
      const it = item({ ...row });
      rows.set(it.id, it);
      return it;
    },
    async update(id, patch: GalleryPatch) {
      events.push("update");
      if (options.failUpdate) throw new Error("update failed (test)");
      const cur = rows.get(id);
      if (!cur) return null;
      const next = { ...cur, ...patch };
      rows.set(id, next);
      return next;
    },
    async delete(id) {
      events.push(`delete row ${id}`);
      const cur = rows.get(id) ?? null;
      rows.delete(id);
      return cur;
    },
  };
  const storage: GalleryStorage = {
    async upload(path, bytes, contentType) {
      events.push(`upload ${path}`);
      files.set(path, { bytes, contentType });
    },
    async remove(path) {
      events.push(`remove ${path}`);
      if (options.failRemove) throw new Error("storage down (test)");
      files.delete(path);
    },
    publicUrl: url,
  };
  const settings = { galleryMaxUploadMb: 8, videoHosts: ["youtube", "vimeo"] } as unknown as Settings;
  const acts = [{ id: "dj" }, { id: "piano" }] as Act[];
  const logs: string[] = [];
  const service = createGalleryService({
    store,
    storage,
    processImage: processGalleryImage,
    loadConfig: async () => ({ settings, acts }),
    randomHex: () => (++n).toString(16).padStart(32, "0"),
    log: (m) => logs.push(m),
  });
  return { service, rows, files, events, settings, logs };
}

const fields = (over: Partial<GalleryFields> = {}): GalleryFields => ({
  captionMk: "Свадба",
  captionEn: "Wedding",
  actId: "dj",
  eventType: "wedding",
  sortOrder: 0,
  isPublished: true,
  ...over,
});

describe("gallery service", () => {
  it("stores the processed photo under a random name, then saves the row", async () => {
    const f = fakes();
    const r = await f.service.uploadPhoto({ bytes: await jpegWithLocation() }, fields());
    if (!r.ok) throw new Error(r.error);
    expect(f.events).toEqual([`upload ${"0".repeat(31)}1.jpg`, "insert"]);
    expect(r.item).toMatchObject({ kind: "image", imagePath: `${"0".repeat(31)}1.jpg`, imageWidth: 2000, imageHeight: 1333 });
    const stored = f.files.get(r.item.imagePath!)!;
    expect(stored.contentType).toBe("image/jpeg");
    expect((await metadataOf(stored.bytes)).exif).toBeUndefined();
    expect(has(stored.bytes, TEST_CAMERA)).toBe(false);
  });

  it("refuses wrong types and oversized files before storing anything", async () => {
    const f = fakes();
    for (const bytes of [await gif(), pdfFile(), textFile()]) {
      expect(await f.service.uploadPhoto({ bytes }, fields())).toEqual({ ok: false, status: 415, error: "unsupported_type" });
    }
    const big = await noisePng(9);
    expect(big.length).toBeGreaterThan(8 * 1024 * 1024);
    expect(sniffImageType(big)).toBe("png");
    expect(await f.service.uploadPhoto({ bytes: big }, fields())).toEqual({ ok: false, status: 413, error: "file_too_large", maxMb: 8 });
    expect(f.files.size).toBe(0);
    expect(f.rows.size).toBe(0);
    expect(f.events).toEqual([]);
  });

  it("follows the size limit in Settings", async () => {
    const f = fakes();
    f.settings.galleryMaxUploadMb = 1;
    const photo = await noisePng(1.2);
    expect(await f.service.uploadPhoto({ bytes: photo }, fields())).toMatchObject({ status: 413, maxMb: 1 });
    f.settings.galleryMaxUploadMb = 2;
    expect((await f.service.uploadPhoto({ bytes: photo }, fields())).ok).toBe(true);
  });

  it("refuses to publish a photo without both captions, and saves nothing", async () => {
    const f = fakes();
    expect(await f.service.uploadPhoto({ bytes: await jpegWithLocation(400, 300) }, fields({ captionEn: "" }))).toEqual({
      ok: false,
      status: 400,
      error: "captions_required",
    });
    expect(f.files.size).toBe(0);
    // Unpublished it may be saved; publishing it later is refused until both captions are there.
    const r = await f.service.uploadPhoto({ bytes: await jpegWithLocation(400, 300) }, fields({ captionEn: "", isPublished: false }));
    if (!r.ok) throw new Error(r.error);
    expect(await f.service.update(r.item.id, { isPublished: true })).toMatchObject({ status: 400, error: "captions_required" });
    expect(await f.service.update(r.item.id, { captionMk: " ", captionEn: "Wedding", isPublished: true })).toMatchObject({ error: "captions_required" });
    const ok = await f.service.update(r.item.id, { captionEn: "Wedding", isPublished: true });
    expect(ok.ok && ok.item.isPublished).toBe(true);
    // A published photo cannot lose a caption either.
    expect(await f.service.update(r.item.id, { captionMk: "" })).toMatchObject({ error: "captions_required" });
  });

  it("edge case 18: when the row cannot be saved, the stored file is deleted again", async () => {
    const f = fakes({ failInsert: true });
    await expect(f.service.uploadPhoto({ bytes: await jpegWithLocation(400, 300) }, fields())).rejects.toThrow("insert failed");
    const path = `${"0".repeat(31)}1.jpg`;
    expect(f.events).toEqual([`upload ${path}`, "insert", `remove ${path}`]);
    expect(f.files.size).toBe(0);
  });

  it("edge case 18: deleting removes the row first, then the file", async () => {
    const f = fakes();
    const r = await f.service.uploadPhoto({ bytes: await jpegWithLocation(400, 300) }, fields());
    if (!r.ok) throw new Error(r.error);
    f.events.length = 0;
    expect(await f.service.remove(r.item.id)).toEqual({ ok: true, fileRemoved: true });
    expect(f.events).toEqual([`delete row ${r.item.id}`, `remove ${r.item.imagePath}`]);
    expect(f.files.size).toBe(0);
    expect(f.rows.size).toBe(0);
    expect(await f.service.remove(r.item.id)).toEqual({ ok: false, status: 404, error: "not_found" });
  });

  it("a file that cannot be deleted is reported, and the row stays deleted", async () => {
    const f = fakes({ failRemove: true });
    const r = await f.service.uploadPhoto({ bytes: await jpegWithLocation(400, 300) }, fields());
    if (!r.ok) throw new Error(r.error);
    expect(await f.service.remove(r.item.id)).toEqual({ ok: true, fileRemoved: false });
    expect(f.rows.size).toBe(0);
    expect(f.logs.join("\n")).toContain(r.item.imagePath!);
  });

  it("adds video links only for allowed sites, stored in canonical form", async () => {
    const f = fakes();
    const r = await f.service.addVideo("https://youtu.be/aqz-KE-bpKQ", fields({ captionMk: "", captionEn: "" }));
    expect(r.ok && r.item).toMatchObject({ kind: "video", videoUrl: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", imagePath: null, isPublished: true });
    expect(await f.service.addVideo("http://youtu.be/aqz-KE-bpKQ", fields())).toMatchObject({ status: 400, fieldErrors: { videoUrl: ["not_https"] } });
    expect(await f.service.addVideo("https://example.com/v", fields())).toMatchObject({ fieldErrors: { videoUrl: ["unknown_host"] } });
    f.settings.videoHosts = ["vimeo"];
    expect(await f.service.addVideo("https://youtu.be/aqz-KE-bpKQ", fields())).toMatchObject({ fieldErrors: { videoUrl: ["host_not_allowed"] } });
    expect((await f.service.addVideo("https://vimeo.com/76979871", fields())).ok).toBe(true);
    expect(await f.service.addVideo("https://vimeo.com/76979871", fields({ actId: "sax" }))).toMatchObject({ fieldErrors: { actId: ["Unknown act"] } });
  });

  it("a new poster replaces the old one: new file, row, then the old file goes; a failed row update leaves no new file", async () => {
    const f = fakes();
    const v = await f.service.addVideo("https://vimeo.com/76979871", fields());
    if (!v.ok) throw new Error(v.error);
    const first = await f.service.setPoster(v.item.id, { bytes: await jpegWithLocation(1280, 720) });
    if (!first.ok) throw new Error(first.error);
    const firstPath = first.item.imagePath!;
    f.events.length = 0;
    const second = await f.service.setPoster(v.item.id, { bytes: await jpegWithLocation(1280, 720) });
    if (!second.ok) throw new Error(second.error);
    expect(f.events).toEqual([`upload ${second.item.imagePath}`, "update", `remove ${firstPath}`]);
    expect([...f.files.keys()]).toEqual([second.item.imagePath]);

    const removed = await f.service.update(v.item.id, { removePoster: true });
    expect(removed.ok && removed.item.imagePath).toBeNull();
    expect(f.files.size).toBe(0);

    const photo = await f.service.uploadPhoto({ bytes: await jpegWithLocation(400, 300) }, fields());
    if (!photo.ok) throw new Error(photo.error);
    expect(await f.service.setPoster(photo.item.id, { bytes: await jpegWithLocation(400, 300) })).toMatchObject({ error: "not_a_video" });

    const broken = fakes({ failUpdate: true });
    const v2 = await broken.service.addVideo("https://vimeo.com/76979871", fields());
    if (!v2.ok) throw new Error(v2.error);
    await expect(broken.service.setPoster(v2.item.id, { bytes: await jpegWithLocation(400, 300) })).rejects.toThrow("update failed");
    expect(broken.files.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The upload handler
// ---------------------------------------------------------------------------

describe("POST /api/admin/gallery/upload handler", () => {
  const formWith = (bytes: Uint8Array, name: string, type: string, extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], name, { type }));
    for (const [k, v] of Object.entries(extra)) form.set(k, v);
    return form;
  };
  const published = { captionMk: "Свадба", captionEn: "Wedding", actId: "dj", eventType: "wedding", isPublished: "true" };

  it("refuses a body clearly over the limit from its Content-Length, without reading it", async () => {
    const f = fakes();
    let read = false;
    const r = await handleGalleryUpload(
      {
        contentLength: 8 * 1024 * 1024 + MULTIPART_OVERHEAD + 1,
        readForm: async () => {
          read = true;
          return new FormData();
        },
      },
      { service: f.service, publicUrl: url },
    );
    expect(r).toEqual({ status: 413, body: { error: "file_too_large", maxMb: 8 } });
    expect(read).toBe(false);
  });

  it("201 for a photo; 415 for a text file named .jpg and a GIF; 413 for 9 MB; 400 without a file or captions", async () => {
    const f = fakes();
    const deps = { service: f.service, publicUrl: url };
    const send = (form: FormData) => handleGalleryUpload({ contentLength: null, readForm: async () => form }, deps);

    const ok = await send(formWith(await jpegWithLocation(), "IMG_0001.jpg", "image/jpeg", published));
    expect(ok.status).toBe(201);
    const body = ok.body as { item: { imageUrl: string } };
    expect(body.item).toMatchObject({ kind: "image", width: 2000, height: 1333, isPublished: true, captionEn: "Wedding" });
    expect(body.item.imageUrl).not.toContain("IMG_0001");

    expect((await send(formWith(textFile(), "holiday.jpg", "image/jpeg", published))).body).toEqual({ error: "unsupported_type" });
    expect((await send(formWith(await gif(), "party.gif", "image/gif", published))).status).toBe(415);
    expect(await send(formWith(await noisePng(9), "big.png", "image/png", published))).toEqual({ status: 413, body: { error: "file_too_large", maxMb: 8 } });
    expect((await send(new FormData())).body).toMatchObject({ error: "invalid_request", fieldErrors: { file: ["Required"] } });
    expect((await send(formWith(await jpegWithLocation(400, 300), "a.jpg", "image/jpeg", { ...published, captionEn: "" }))).body).toEqual({ error: "captions_required" });
    expect((await send(formWith(await jpegWithLocation(400, 300), "a.jpg", "image/jpeg", { ...published, eventType: "rave" }))).status).toBe(400);
    expect(f.files.size).toBe(1);
  });

  it("JSON routes: add a video, refuse publishing a photo without captions", async () => {
    const f = fakes();
    const deps = { service: f.service, publicUrl: url };
    expect((await handleAddVideo({ videoUrl: "https://vimeo.com/76979871" }, deps)).status).toBe(201);
    expect((await handleAddVideo({ videoUrl: "ftp://x" }, deps)).body).toMatchObject({ fieldErrors: { videoUrl: ["not_https"] } });
    const photo = await f.service.uploadPhoto({ bytes: await jpegWithLocation(400, 300) }, fields({ captionEn: "", isPublished: false }));
    if (!photo.ok) throw new Error(photo.error);
    expect(await handleUpdateGalleryItem(photo.item.id, { isPublished: true }, deps)).toEqual({ status: 400, body: { error: "captions_required" } });
    expect((await handleUpdateGalleryItem("not-an-id", {}, deps)).status).toBe(404);
  });
});
