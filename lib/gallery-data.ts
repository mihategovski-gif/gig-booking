// Real dependencies of the gallery service: the gallery_items table and the
// public "gallery" Storage bucket, both through Supabase with the secret key
// (server only, section 14), and sharp for the photos.
import "server-only";
import { randomBytes } from "node:crypto";
import { cache } from "react";
import { supabaseAvailabilityData } from "./availability-data";
import { db } from "./db";
import { galleryColumns, mapGalleryRow } from "./db-mappers";
import {
  createGalleryService,
  galleryFilters,
  toPublicItem,
  type GalleryService,
  type GalleryStorage,
  type GalleryStore,
  type PublicGalleryItem,
} from "./gallery";
import { processGalleryImage } from "./gallery-image";
import { loadSiteConfig } from "./site-data";

export const GALLERY_BUCKET = "gallery";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

type Row = Record<string, unknown>;

const ordered = <T extends { order: (c: string, o: { ascending: boolean }) => T }>(q: T) =>
  q.order("sort_order", { ascending: true }).order("created_at", { ascending: false }).order("id", { ascending: true });

export const supabaseGalleryStore: GalleryStore = {
  async list() {
    const { data, error } = await ordered(db().from("gallery_items").select("*"));
    if (error) fail("read the gallery", error);
    return ((data ?? []) as Row[]).map(mapGalleryRow);
  },

  async listPublished() {
    const { data, error } = await ordered(db().from("gallery_items").select("*").eq("is_published", true));
    if (error) fail("read the gallery", error);
    return ((data ?? []) as Row[]).map(mapGalleryRow);
  },

  async get(id) {
    const { data, error } = await db().from("gallery_items").select("*").eq("id", id).maybeSingle();
    if (error) fail("read the gallery item", error);
    return data ? mapGalleryRow(data as Row) : null;
  },

  async insert(row) {
    const { data, error } = await db().from("gallery_items").insert(galleryColumns(row)).select("*").single();
    if (error || !data) fail("save the gallery item", error);
    return mapGalleryRow(data as Row);
  },

  async update(id, patch) {
    const columns = galleryColumns(patch);
    if (Object.keys(columns).length === 0) return this.get(id);
    const { data, error } = await db().from("gallery_items").update(columns).eq("id", id).select("*");
    if (error) fail("update the gallery item", error);
    const rows = (data ?? []) as Row[];
    return rows.length === 1 ? mapGalleryRow(rows[0]) : null;
  },

  async delete(id) {
    // One row, by id.
    const { data, error } = await db().from("gallery_items").delete().eq("id", id).select("*");
    if (error) fail("delete the gallery item", error);
    const rows = (data ?? []) as Row[];
    return rows.length === 1 ? mapGalleryRow(rows[0]) : null;
  },
};

/** Public URL of a file in the bucket. Random names never change, so browsers may keep them for a year. */
export function galleryPublicUrl(path: string): string {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  return `${base}/storage/v1/object/public/${GALLERY_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

export const supabaseGalleryStorage: GalleryStorage = {
  async upload(path, bytes, contentType) {
    const { error } = await db()
      .storage.from(GALLERY_BUCKET)
      .upload(path, bytes, { contentType, cacheControl: "31536000", upsert: false });
    if (error) fail("store the file", error);
  },

  async remove(path) {
    // One file, by its exact name.
    const { error } = await db().storage.from(GALLERY_BUCKET).remove([path]);
    if (error) fail("delete the file", error);
  },

  publicUrl: galleryPublicUrl,
};

let service: GalleryService | null = null;

export function galleryService(): GalleryService {
  service ??= createGalleryService({
    store: supabaseGalleryStore,
    storage: supabaseGalleryStorage,
    processImage: processGalleryImage,
    loadConfig: () => supabaseAvailabilityData.loadConfig(),
    randomHex: () => randomBytes(16).toString("hex"),
  });
  return service;
}

/** Published items for the public pages, read once per request. */
export const loadPublishedGallery = cache(() => supabaseGalleryStore.listPublished());

/**
 * What a public page passes to the gallery grid: published items only, in
 * display order, in the page's language, with the act names and the filter
 * chips. `actId` keeps one act's items (act pages); `limit` keeps the first n
 * (home page: 6).
 */
export async function publicGallery(locale: "mk" | "en", options: { actId?: string; limit?: number } = {}) {
  const [rows, config] = await Promise.all([loadPublishedGallery(), loadSiteConfig()]);
  let items = rows.map((r) => toPublicItem(r, locale, galleryPublicUrl)).filter((i): i is PublicGalleryItem => i !== null);
  if (options.actId) items = items.filter((i) => i.actId === options.actId);
  if (options.limit !== undefined) items = items.slice(0, options.limit);
  const actNames = Object.fromEntries(config.acts.map((a) => [a.id, locale === "mk" ? a.nameMk : a.nameEn]));
  return { items, actNames, filters: galleryFilters(items, config.acts) };
}
