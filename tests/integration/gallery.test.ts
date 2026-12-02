// Gallery (plan section 21) against a real PostgreSQL test database (PGlite,
// or TEST_DATABASE_URL; never DATABASE_URL), with all migrations applied and
// an in-memory stand-in for the Storage bucket.
//
// - Edge case 18 with a real database failure: the row is refused by a
//   database check, and the file stored a moment before is deleted again.
// - Deleting an item removes the row, then the file.
// - The database itself refuses a published photo without both captions
//   (migration 0010), and orders items by sort_order, then newest first.
// - The two new settings (upload limit, video sites) are saved and kept.
import { DateTime } from "luxon";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminSettingsSchema, toSettingsForm } from "@/lib/admin-settings";
import { galleryColumns, mapGalleryRow } from "@/lib/db-mappers";
import { createGalleryService, type GalleryFields, type GalleryStorage, type GalleryStore } from "@/lib/gallery";
import { processGalleryImage } from "@/lib/gallery-image";
import type { SqlClient } from "../../scripts/db/migrator";
import { bookingEnv } from "../helpers/booking-env";
import { jpegWithLocation, metadataOf } from "../helpers/gallery-images";
import { openTestDb, testDbAvailable, type TestDb } from "../helpers/test-db";

const available = await testDbAvailable();

type Row = Record<string, unknown>;

function sqlGalleryStore(db: SqlClient): GalleryStore {
  const order = "order by sort_order, created_at desc, id";
  return {
    async list() {
      return (await db.query<Row>(`select * from gallery_items ${order}`)).rows.map(mapGalleryRow);
    },
    async listPublished() {
      return (await db.query<Row>(`select * from gallery_items where is_published ${order}`)).rows.map(mapGalleryRow);
    },
    async get(id) {
      const { rows } = await db.query<Row>("select * from gallery_items where id = $1", [id]);
      return rows[0] ? mapGalleryRow(rows[0]) : null;
    },
    async insert(row) {
      const cols = galleryColumns(row);
      const names = Object.keys(cols);
      const { rows } = await db.query<Row>(
        `insert into gallery_items (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
        Object.values(cols),
      );
      return mapGalleryRow(rows[0]);
    },
    async update(id, patch) {
      const cols = galleryColumns(patch);
      const names = Object.keys(cols);
      if (names.length === 0) return this.get(id);
      const { rows } = await db.query<Row>(
        `update gallery_items set ${names.map((n, i) => `${n} = $${i + 2}`).join(", ")} where id = $1 returning *`,
        [id, ...Object.values(cols)],
      );
      return rows[0] ? mapGalleryRow(rows[0]) : null;
    },
    async delete(id) {
      const { rows } = await db.query<Row>("delete from gallery_items where id = $1 returning *", [id]);
      return rows[0] ? mapGalleryRow(rows[0]) : null;
    },
  };
}

/** The bucket: a map of file names, with a log of what happened in which order. */
function memoryBucket(events: string[]) {
  const files = new Map<string, Uint8Array>();
  const storage: GalleryStorage = {
    async upload(path, bytes) {
      events.push(`file stored ${path}`);
      files.set(path, bytes);
    },
    async remove(path) {
      events.push(`file deleted ${path}`);
      files.delete(path);
    },
    publicUrl: (p) => `https://proj.supabase.test/storage/v1/object/public/gallery/${p}`,
  };
  return { files, storage };
}

const fields = (over: Partial<GalleryFields> = {}): GalleryFields => ({
  captionMk: "Свадба на езерото",
  captionEn: "Wedding by the lake",
  actId: "piano",
  eventType: "wedding",
  sortOrder: 0,
  isPublished: true,
  ...over,
});

describe.skipIf(!available)("gallery (integration)", () => {
  let t: TestDb;
  let env: Awaited<ReturnType<typeof bookingEnv>>;
  let events: string[];
  let bucket: ReturnType<typeof memoryBucket>;
  let store: GalleryStore;
  let service: ReturnType<typeof createGalleryService>;
  let n: number;

  beforeEach(async () => {
    t = await openTestDb();
    env = await bookingEnv(t);
    events = [];
    n = 0;
    bucket = memoryBucket(events);
    const sql = sqlGalleryStore(t.db);
    // The same store, logging when a row is written, so the order can be checked.
    store = {
      ...sql,
      async insert(row) {
        events.push("row insert");
        return sql.insert(row);
      },
      async delete(id) {
        events.push("row delete");
        return sql.delete(id);
      },
    };
    service = createGalleryService({
      store,
      storage: bucket.storage,
      processImage: processGalleryImage,
      loadConfig: () => env.data.loadConfig(),
      randomHex: () => (++n).toString(16).padStart(32, "0"),
      log: () => {},
    });
  });
  afterEach(async () => {
    await t.close();
  });

  const count = async () => Number((await t.db.query<{ n: unknown }>("select count(*) as n from gallery_items")).rows[0].n);

  it("edge case 18: a row the database refuses leaves no file behind", async () => {
    // 201 characters: the service passes it through, the database check (at most 200) refuses it.
    const tooLong = "x".repeat(201);
    await expect(service.uploadPhoto({ bytes: await jpegWithLocation(800, 600) }, fields({ captionEn: tooLong }))).rejects.toThrow();
    const path = `${"0".repeat(31)}1.jpg`;
    expect(events).toEqual([`file stored ${path}`, "row insert", `file deleted ${path}`]);
    expect(bucket.files.size).toBe(0);
    expect(await count()).toBe(0);
  });

  it("a photo is stored without metadata and saved with its size; deleting removes the row, then the file", async () => {
    const r = await service.uploadPhoto({ bytes: await jpegWithLocation() }, fields());
    if (!r.ok) throw new Error(r.error);
    expect(r.item).toMatchObject({ kind: "image", imageWidth: 2000, imageHeight: 1333, isPublished: true, actId: "piano", eventType: "wedding" });
    const { rows } = await t.db.query<Row>("select image_path, image_width, image_height, video_url from gallery_items");
    expect(rows).toEqual([{ image_path: r.item.imagePath, image_width: 2000, image_height: 1333, video_url: null }]);
    expect((await metadataOf(bucket.files.get(r.item.imagePath!)!)).exif).toBeUndefined();

    events.length = 0;
    expect(await service.remove(r.item.id)).toEqual({ ok: true, fileRemoved: true });
    expect(events).toEqual(["row delete", `file deleted ${r.item.imagePath}`]);
    expect(await count()).toBe(0);
    expect(bucket.files.size).toBe(0);
  });

  it("the database refuses a published photo without both captions (migration 0010); a video may have none", async () => {
    const insert = (over: Record<string, unknown>) =>
      t.db.query(
        "insert into gallery_items (kind, image_path, video_url, caption_mk, caption_en, is_published) values ($1, $2, $3, $4, $5, $6)",
        [over.kind ?? "image", over.image_path ?? "a.jpg", over.video_url ?? null, over.caption_mk ?? "", over.caption_en ?? "", over.is_published ?? true],
      );
    await expect(insert({ caption_mk: "Свадба", caption_en: "" })).rejects.toThrow(/gallery_items_published_captions/);
    await expect(insert({ caption_mk: "  ", caption_en: "Wedding" })).rejects.toThrow(/gallery_items_published_captions/);
    await insert({ caption_mk: "", caption_en: "", is_published: false });
    await insert({ caption_mk: "Свадба", caption_en: "Wedding" });
    await insert({ kind: "video", image_path: null, video_url: "https://vimeo.com/76979871" });
    expect(await count()).toBe(3);
    await expect(t.db.query("update gallery_items set is_published = true where caption_en = ''")).rejects.toThrow(/gallery_items_published_captions/);
  });

  it("orders by sort_order, then newest first; only published items are public", async () => {
    const add = async (caption: string, sortOrder: number, isPublished = true) => {
      const r = await service.addVideo("https://vimeo.com/76979871", fields({ captionEn: caption, sortOrder, isPublished }));
      if (!r.ok) throw new Error(r.error);
      // Distinct creation times, oldest first.
      await t.db.query("update gallery_items set created_at = $2 where id = $1", [r.item.id, DateTime.utc(2026, 11, 1).plus({ minutes: n * 10 }).toISO()]);
      n++;
    };
    await add("old, order 0", 0);
    await add("new, order 0", 0);
    await add("order -1", -1);
    await add("order 5", 5);
    await add("hidden", -5, false);
    expect((await store.list()).map((i) => i.captionEn)).toEqual(["hidden", "order -1", "new, order 0", "old, order 0", "order 5"]);
    expect((await store.listPublished()).map((i) => i.captionEn)).toEqual(["order -1", "new, order 0", "old, order 0", "order 5"]);
  });

  it("saves the upload limit and the video sites in Settings, and keeps them when an older caller leaves them out", async () => {
    const config = await env.data.loadConfig();
    expect(config.settings).toMatchObject({ galleryMaxUploadMb: 8, videoHosts: ["youtube", "vimeo"] });

    const form = toSettingsForm(config);
    form.settings.galleryMaxUploadMb = 5;
    form.settings.videoHosts = ["vimeo"];
    await env.settingsStore.save(adminSettingsSchema.parse(form));
    expect((await env.data.loadConfig()).settings).toMatchObject({ galleryMaxUploadMb: 5, videoHosts: ["vimeo"] });
    // The upload limit takes effect at once.
    expect(await service.limits()).toEqual({ maxUploadBytes: 5 * 1024 * 1024, maxMb: 5, videoHosts: ["vimeo"] });
    expect(await service.addVideo("https://youtu.be/aqz-KE-bpKQ", fields())).toMatchObject({ fieldErrors: { videoUrl: ["host_not_allowed"] } });

    // The previous version of the code (during a deploy) does not send the new keys.
    const { rows } = await t.db.query<Row>("select * from settings");
    const s = rows[0];
    const old = {
      timezone: s.timezone, slot_step_min: s.slot_step_min, duration_step_min: s.duration_step_min, min_hours: s.min_hours,
      max_hours: s.max_hours, min_notice_hours: s.min_notice_hours, horizon_days: s.horizon_days,
      pending_expiry_hours: s.pending_expiry_hours, review_link_days: s.review_link_days,
      blocking_calendar_ids: s.blocking_calendar_ids, gigs_calendar_id: s.gigs_calendar_id ?? "", social_links: s.social_links, service_area: s.service_area,
    };
    const hours = (await t.db.query<Row>("select weekday, opens_at::text as opens_at, closes_at::text as closes_at, is_closed from bookable_hours")).rows;
    await t.db.query("select update_admin_settings($1::jsonb, $2::jsonb, '[]'::jsonb)", [JSON.stringify(old), JSON.stringify(hours)]);
    expect((await env.data.loadConfig()).settings).toMatchObject({ galleryMaxUploadMb: 5, videoHosts: ["vimeo"] });

    // Only sites the code can embed may be stored, and the limit stays within 1 to 20 MB.
    await expect(t.db.query("update settings set video_hosts = '{youtube,dailymotion}'")).rejects.toThrow();
    await expect(t.db.query("update settings set gallery_max_upload_mb = 50")).rejects.toThrow();
  });
});
