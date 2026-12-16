// Milestone 11, "done when": upload, video link, publish, filters and lightbox
// work; wrong-type and oversized uploads are refused. Also: a stored photo has
// no metadata (no location), a photo cannot be published without captions in
// both languages, the gallery page, its filters and the lightbox work with the
// keyboard alone, and the home page shows the gallery.
//
// Milestone 12: the browser checks the type and size and shrinks every photo
// before sending it, so a request stays under Netlify's body limit. An 8 MB
// camera photo is sent as well under 4.5 MB and stored upright at 2000 px with
// no metadata; a file the browser cannot decode shows a clear message and
// nothing is sent.
//
// Uses the REAL site, database and Storage bucket "gallery", with generated
// test images (tests/helpers/gallery-images.ts) and a public test video link
// (YouTube's embed is blocked in the browser, so nothing is loaded from it).
// Every test item and its stored file is deleted at the end, also when a
// check fails, and the bucket's file list is compared with the one before.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { adminDb } from "../../scripts/bookings/booking-tools";
import { HOST_BODY_LIMIT_BYTES, UPLOAD_BUDGET_BYTES } from "../../lib/upload-resize";
import {
  TEST_CAMERA,
  TEST_GPS,
  brokenJpeg,
  eightMbPhoto,
  exifHasGps,
  gif,
  jpegAppSegments,
  jpegWithLocation,
  metadataOf,
  noisePng,
  pngWithText,
  textFile,
} from "../helpers/gallery-images";
import { ADMIN_EMAIL, DEPLOYED, expectNoAxeViolations, signInAsAdmin } from "./helpers";

const MARK = "E2E gallery test";
const VIDEO = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
const BUCKET = "gallery";

test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed to sign in");
test.skip(DEPLOYED, "Uploads to and lists the storage bucket of the project in .env.local, and would show test items on a live gallery");
test.setTimeout(300_000);

/** Every file in the bucket, with its size (read only). */
async function bucketFiles(prefix = ""): Promise<string[]> {
  const out: string[] = [];
  const { data, error } = await adminDb().storage.from(BUCKET).list(prefix, { limit: 1000 });
  if (error) throw new Error(`Could not list the bucket: ${error.message}`);
  for (const o of data ?? []) {
    const p = prefix ? `${prefix}/${o.name}` : o.name;
    if (o.id === null) out.push(...(await bucketFiles(p)));
    else out.push(p);
  }
  return out.sort();
}

async function testRows() {
  const { data, error } = await adminDb()
    .from("gallery_items")
    .select("*")
    .or(`caption_mk.ilike.%${MARK}%,caption_en.ilike.%${MARK}%`)
    .order("created_at");
  if (error) throw new Error(`Could not look up test items: ${error.message}`);
  return data ?? [];
}

async function rowByCaption(caption: string) {
  const row = (await testRows()).find((r) => r.caption_mk === caption || r.caption_en === caption);
  if (!row) throw new Error(`No test item "${caption}"`);
  return row as Record<string, unknown> & { id: string; image_path: string | null };
}

/** Presses Tab until `target` has focus (keyboard only, no clicks). */
async function tabTo(page: Page, target: Locator, max = 80) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`Tab never reached ${target}`);
}

/** One upload as the admin page sent it (recorded in the page, see addInitScript below). */
interface SentUpload {
  bodyBytes: number;
  fileBytes: number;
  type: string;
  width: number;
  height: number;
}

const focusInDialog = (page: Page) => page.evaluate(() => !!document.activeElement?.closest("dialog[open]"));

test("gallery: upload, refuse, captions rule, video, publish, filters and lightbox by keyboard, then everything deleted", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Writes to the real bucket, so it runs once (desktop project)");

  const filesBefore = await bucketFiles();
  const { count: rowsBefore } = await adminDb().from("gallery_items").select("id", { count: "exact", head: true });
  const startedAt = new Date().toISOString();
  console.log(`Bucket before: ${filesBefore.length} file(s); gallery_items before: ${rowsBefore} row(s)`);

  const capA = { mk: `${MARK}: пијано на свадба`, en: `${MARK}: piano at a wedding` };
  const capB = { mk: `${MARK}: пијано во клуб`, en: `${MARK}: piano in a club` };
  const capV = { mk: `${MARK}: видео`, en: `${MARK}: video` };

  try {
    await signInAsAdmin(page);
    // Records every upload the admin page sends: the exact size of the request
    // body, and the file's size, type and pixels. (Playwright cannot read a
    // multipart body that holds a file, so this is measured in the page.)
    await page.addInitScript(() => {
      const w = window as unknown as { __uploads: SentUpload[] };
      w.__uploads = [];
      const original = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/api/admin/gallery/upload") && init?.body instanceof FormData) {
          const file = init.body.get("file");
          const bodyBytes = (await new Response(init.body).arrayBuffer()).byteLength;
          const entry: SentUpload = { bodyBytes, fileBytes: 0, type: "", width: 0, height: 0 };
          if (file instanceof File) {
            const bitmap = await createImageBitmap(file);
            Object.assign(entry, { fileBytes: file.size, type: file.type, width: bitmap.width, height: bitmap.height });
            bitmap.close();
          }
          w.__uploads.push(entry);
        }
        return original(input, init);
      };
    });
    await page.goto("/admin/gallery");
    await expect(page.getByRole("heading", { level: 1, name: "Галерија" })).toBeVisible();
    await expect(page.getByTestId("gallery-rights")).toContainText("право да ги користите");

    const sentUploads = () => page.evaluate(() => (window as unknown as { __uploads: SentUpload[] }).__uploads);

    const upload = page.getByTestId("gallery-upload");
    const fileInput = upload.getByLabel("Фотографија", { exact: true });
    const uploadError = upload.getByRole("alert");

    // --- 1. Wrong types and an oversized file are refused, and nothing is stored.
    await fileInput.setInputFiles({ name: "holiday.jpg", mimeType: "image/jpeg", buffer: textFile() });
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(uploadError).toHaveText("Ова не е JPEG, PNG или WebP фотографија.");

    await fileInput.setInputFiles({ name: "party.gif", mimeType: "image/gif", buffer: await gif() });
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(uploadError).toHaveText("Ова не е JPEG, PNG или WebP фотографија.");

    const big = await noisePng(9);
    expect(big.length).toBeGreaterThan(8 * 1024 * 1024);
    await fileInput.setInputFiles({ name: "big.png", mimeType: "image/png", buffer: big });
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(uploadError).toHaveText("Датотеката е поголема од 8 MB. Намалете ја и обидете се повторно.");

    // Looks like a JPEG from its first bytes, but the browser cannot decode it.
    await fileInput.setInputFiles({ name: "broken.jpg", mimeType: "image/jpeg", buffer: brokenJpeg() });
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(uploadError).toContainText("Вашиот прелистувач не успеа да ја подготви оваа фотографија за прикачување, па не е испратена.");
    expect(await sentUploads(), "the browser refused all four files itself; none was sent").toEqual([]);

    // The same through the API: 415 and 413.
    const post = (name: string, mimeType: string, buffer: Buffer) =>
      page.request.post("/api/admin/gallery/upload", {
        multipart: { file: { name, mimeType, buffer }, captionMk: capA.mk, captionEn: capA.en, isPublished: "true" },
      });
    const wrong = await post("photo.png", "image/png", textFile());
    expect([wrong.status(), await wrong.json()]).toEqual([415, { error: "unsupported_type" }]);
    const tooBig = await post("big.png", "image/png", big);
    expect([tooBig.status(), await tooBig.json()]).toEqual([413, { error: "file_too_large", maxMb: 8 }]);
    expect(await bucketFiles()).toEqual(filesBefore);
    expect(await testRows()).toEqual([]);
    console.log("Refused in the browser, nothing sent: text file named .jpg, GIF, 9 MB PNG, undecodable JPEG. Refused by the server through the API: 415, 413; bucket unchanged");

    // --- 2. A photo with GPS location in its EXIF and XMP is uploaded and published.
    const original = await jpegWithLocation();
    expect(exifHasGps((await metadataOf(original)).exif)).toBe(true);
    await fileInput.setInputFiles({ name: "IMG_2041.jpg", mimeType: "image/jpeg", buffer: original });
    await upload.getByLabel("Опис (македонски)").fill(capA.mk);
    await upload.getByLabel("Опис (англиски)").fill(capA.en);
    await upload.getByLabel(/^Настап/).selectOption("piano");
    await upload.getByLabel(/^Вид на настан/).selectOption("wedding");
    await upload.getByLabel("Редослед").fill("-9999");
    await upload.getByLabel("Објави на сајтот").check();
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(upload.getByText("Фотографијата е прикачена.")).toBeVisible();

    const a = await rowByCaption(capA.en);
    expect(a).toMatchObject({ kind: "image", is_published: true, act_id: "piano", event_type: "wedding", image_width: 2000, image_height: 1333, sort_order: -9999 });
    expect(a.image_path).toMatch(/^[0-9a-f]{32}\.jpg$/);
    const stored = await request.get(`${process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/+$/, "")}/storage/v1/object/public/${BUCKET}/${a.image_path}`);
    expect(stored.status()).toBe(200);
    expect(stored.headers()["content-type"]).toBe("image/jpeg");
    const bytes = await stored.body();
    const meta = await metadataOf(bytes);
    expect(meta).toMatchObject({ format: "jpeg", width: 2000, height: 1333 });
    expect([meta.exif, meta.xmp, meta.iptc, meta.icc]).toEqual([undefined, undefined, undefined, undefined]);
    expect(jpegAppSegments(bytes).filter((s) => s.marker !== 0xe0)).toEqual([]);
    for (const trace of [TEST_CAMERA, TEST_GPS.xmp, "GPS", "Exif"]) expect(bytes.includes(trace)).toBe(false);
    console.log(`Stored ${a.image_path}: ${bytes.length} bytes, 2000 x 1333, no EXIF, XMP, IPTC or ICC; original had GPS in EXIF and XMP`);
    const sentA = await sentUploads();
    expect(sentA).toHaveLength(1);
    expect(sentA[0]).toMatchObject({ type: "image/jpeg", width: 2000, height: 1333 });

    // --- 2b. An 8 MB camera photo (the default limit), stored sideways with GPS:
    // the browser sends it well under Netlify's ~4.5 MB, upright and at most 2000 px.
    const MiB = 1024 * 1024;
    const eight = await eightMbPhoto();
    const eightMeta = await metadataOf(eight);
    expect(eight.length).toBeGreaterThan(7.5 * MiB);
    expect(eight.length).toBeLessThanOrEqual(8 * MiB);
    expect([eightMeta.width, eightMeta.height, eightMeta.orientation, exifHasGps(eightMeta.exif)]).toEqual([6000, 4000, 6, true]);
    const capE = { mk: `${MARK}: 8 MB фотографија`, en: `${MARK}: 8 MB photo` };
    await fileInput.setInputFiles({ name: "DSC_0001.JPG", mimeType: "image/jpeg", buffer: eight });
    await upload.getByLabel("Опис (македонски)").fill(capE.mk);
    await upload.getByLabel("Опис (англиски)").fill(capE.en);
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(upload.getByText("Фотографијата е прикачена.")).toBeVisible({ timeout: 30_000 });
    const sentAll = await sentUploads();
    expect(sentAll).toHaveLength(2);
    const sent = sentAll[1];
    // Shrunk and turned upright in the browser, before the server saw it.
    expect(sent).toMatchObject({ type: "image/jpeg", width: 1333, height: 2000 });
    expect(sent.fileBytes).toBeLessThanOrEqual(UPLOAD_BUDGET_BYTES);
    expect(sent.bodyBytes).toBeLessThan(HOST_BODY_LIMIT_BYTES);
    const e8 = await rowByCaption(capE.en);
    expect(e8).toMatchObject({ kind: "image", is_published: false, image_width: 1333, image_height: 2000 });
    expect(e8.image_path).toMatch(/^[0-9a-f]{32}\.jpg$/);
    const e8Bytes = await (await request.get(`${process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/+$/, "")}/storage/v1/object/public/${BUCKET}/${e8.image_path}`)).body();
    const e8Meta = await metadataOf(e8Bytes);
    expect(e8Meta).toMatchObject({ format: "jpeg", width: 1333, height: 2000 });
    expect([e8Meta.exif, e8Meta.xmp, e8Meta.iptc, e8Meta.icc]).toEqual([undefined, undefined, undefined, undefined]);
    for (const trace of [TEST_CAMERA, "GPS", "Exif"]) expect(e8Bytes.includes(trace)).toBe(false);
    console.log(
      `8 MB photo: chose ${(eight.length / MiB).toFixed(2)} MB (6000 x 4000, sideways, GPS); the browser sent a ${sent.width} x ${sent.height} JPEG of ${(sent.fileBytes / MiB).toFixed(2)} MB in a request body of ${(sent.bodyBytes / MiB).toFixed(2)} MB (limit about 4.5 MB); stored ${e8Bytes.length} bytes, 1333 x 2000 upright, no metadata`,
    );
    const cardE = page.locator(`[data-testid="gallery-item"][data-id="${e8.id}"]`);
    await cardE.getByRole("button", { name: "Избриши" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Избриши" }).click();
    await expect(cardE).toHaveCount(0, { timeout: 20_000 }); // the list refreshes after the delete, slower while the whole suite runs

    // --- 2c. Worst case: a PNG of pure noise just under 8 MB does not compress, so
    // the browser has to step down (PNG, then WebP or JPEG at lower quality) to fit.
    const noise = await noisePng(7.5);
    expect(noise.length).toBeLessThanOrEqual(8 * MiB);
    const capN = { mk: `${MARK}: шум`, en: `${MARK}: noise` };
    await fileInput.setInputFiles({ name: "noise.png", mimeType: "image/png", buffer: noise });
    await upload.getByLabel("Опис (македонски)").fill(capN.mk);
    await upload.getByLabel("Опис (англиски)").fill(capN.en);
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(upload.getByText("Фотографијата е прикачена.")).toBeVisible({ timeout: 60_000 });
    const sentNoise = (await sentUploads())[2];
    expect(sentNoise.fileBytes).toBeLessThanOrEqual(UPLOAD_BUDGET_BYTES);
    expect(sentNoise.bodyBytes).toBeLessThan(HOST_BODY_LIMIT_BYTES);
    expect(["image/webp", "image/jpeg"]).toContain(sentNoise.type);
    const n = await rowByCaption(capN.en);
    console.log(
      `Noise PNG: chose ${(noise.length / MiB).toFixed(2)} MB; the browser sent a ${sentNoise.width} x ${sentNoise.height} ${sentNoise.type} of ${(sentNoise.fileBytes / MiB).toFixed(2)} MB (request ${(sentNoise.bodyBytes / MiB).toFixed(2)} MB); stored as ${n.image_path}`,
    );
    const cardN = page.locator(`[data-testid="gallery-item"][data-id="${n.id}"]`);
    await cardN.getByRole("button", { name: "Избриши" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Избриши" }).click();
    await expect(cardN).toHaveCount(0, { timeout: 20_000 });

    // --- 3. A photo with only the Macedonian caption cannot be published.
    await fileInput.setInputFiles({ name: "club.png", mimeType: "image/png", buffer: await pngWithText() });
    await upload.getByLabel("Опис (македонски)").fill(capB.mk);
    await upload.getByLabel(/^Настап/).selectOption("piano");
    await upload.getByLabel(/^Вид на настан/).selectOption("club");
    await upload.getByLabel("Редослед").fill("-9999");
    await expect(upload.getByLabel("Објави на сајтот")).toBeDisabled();
    await expect(upload.getByText("За да ја објавите, напишете опис на двата јазика.")).toBeVisible();
    await upload.getByRole("button", { name: "Прикачи" }).click();
    await expect(upload.getByText("Фотографијата е прикачена.")).toBeVisible();
    const b = await rowByCaption(capB.mk);
    expect(b).toMatchObject({ is_published: false, caption_en: "" });

    const cardB = page.locator(`[data-testid="gallery-item"][data-id="${b.id}"]`);
    await expect(cardB.getByTestId("gallery-captions-missing")).toBeVisible();
    await expect(cardB.getByRole("button", { name: "Објави", exact: true })).toBeDisabled();
    const refused = await page.request.put(`/api/admin/gallery/${b.id}`, { data: { isPublished: true } });
    expect([refused.status(), await refused.json()]).toEqual([400, { error: "captions_required" }]);
    const dbRefused = await adminDb().from("gallery_items").update({ is_published: true }).eq("id", b.id);
    expect(dbRefused.error?.message).toContain("gallery_items_published_captions");
    console.log("Photo without an English caption: publish box disabled, API 400 captions_required, database check refused it");

    // Adding the English caption in Edit allows publishing.
    await cardB.getByRole("button", { name: "Измени" }).click();
    const edit = page.getByRole("dialog");
    await edit.getByLabel("Опис (англиски)").fill(capB.en);
    await edit.getByLabel("Објави на сајтот").check();
    await edit.getByRole("button", { name: "Зачувај" }).click();
    await expect(cardB.getByTestId("gallery-item-state")).toHaveText("Објавено");

    // --- 4. Video links: http and other sites refused; a YouTube link added.
    const video = page.getByTestId("gallery-video");
    await video.getByLabel("Линк до видеото").fill("http://www.youtube.com/watch?v=aqz-KE-bpKQ");
    await video.getByRole("button", { name: "Додај видео" }).click();
    await expect(video.getByRole("alert")).toHaveText("Линкот мора да почнува со https://.");
    await video.getByLabel("Линк до видеото").fill("https://example.com/clip.mp4");
    await video.getByRole("button", { name: "Додај видео" }).click();
    await expect(video.getByRole("alert")).toHaveText("Дозволени се само линкови од YouTube, Vimeo.");
    await video.getByLabel("Линк до видеото").fill(VIDEO.replace("www.youtube.com/watch?v=", "youtu.be/"));
    await video.getByLabel("Опис (македонски)").fill(capV.mk);
    await video.getByLabel("Опис (англиски)").fill(capV.en);
    await video.getByLabel(/^Настап/).selectOption("piano");
    await video.getByLabel(/^Вид на настан/).selectOption("wedding");
    await video.getByLabel("Редослед").fill("-9999");
    await video.getByLabel("Објави на сајтот").check();
    await video.getByRole("button", { name: "Додај видео" }).click();
    await expect(video.getByText("Видеото е додадено.")).toBeVisible();
    const v = await rowByCaption(capV.en);
    expect(v).toMatchObject({ kind: "video", video_url: VIDEO, image_path: null, is_published: true });
    await expectNoAxeViolations(page);

    // --- 5. The public gallery page, by keyboard only.
    const youtube: string[] = [];
    await page.route(/youtube(-nocookie)?\.com|ytimg\.com|googlevideo\.com/, (route) => {
      youtube.push(route.request().url());
      return route.abort();
    });
    await page.goto("/en/gallery");
    await expect(page.locator("h1")).toHaveText("Photos and videos");
    const grid = page.getByTestId("gallery-grid");
    const tile = (id: string) => grid.locator(`li[data-id="${id}"] button`);
    for (const id of [a.id, b.id, v.id]) await expect(tile(id)).toBeVisible();
    await expect(grid.getByRole("button", { name: capA.en })).toBeVisible(); // the caption is the alt text
    await expect(grid.getByRole("button", { name: `Video: ${capV.en}` })).toBeVisible();
    expect(await page.locator("iframe").count()).toBe(0);
    await expectNoAxeViolations(page);

    // Filters (event type only; piano is the only act, so there is no act filter):
    // Tab to "Wedding", Enter; back to "All"; then "Club" with Space.
    const filters = page.getByTestId("gallery-filters");
    await expect(filters.locator("fieldset")).toHaveCount(1);
    await expect(filters.getByRole("button", { name: "Piano", exact: true })).toHaveCount(0);
    const wedding = filters.getByRole("button", { name: "Wedding", exact: true });
    await tabTo(page, wedding);
    await page.keyboard.press("Enter");
    await expect(wedding).toHaveAttribute("aria-pressed", "true");
    await expect(tile(a.id)).toBeVisible();
    await expect(tile(v.id)).toBeVisible();
    await expect(tile(b.id)).toHaveCount(0);

    // "All" is the chip just before "Wedding".
    const allEvents = filters.locator("fieldset").nth(0).getByRole("button", { name: "All" });
    await page.keyboard.press("Shift+Tab");
    await expect(allEvents).toBeFocused();
    await page.keyboard.press("Space");
    await expect(allEvents).toHaveAttribute("aria-pressed", "true");
    await expect(tile(b.id)).toBeVisible();
    const club = filters.getByRole("button", { name: "Club", exact: true });
    await tabTo(page, club, 20);
    await page.keyboard.press("Space");
    await expect(club).toHaveAttribute("aria-pressed", "true");
    await expect(tile(b.id)).toBeVisible();
    await expect(tile(a.id)).toHaveCount(0);
    await expect(tile(v.id)).toHaveCount(0);
    await page.keyboard.press("Space"); // pressing the chosen chip again clears it
    await expect(club).toHaveAttribute("aria-pressed", "false");
    await expect(tile(a.id)).toBeVisible();
    console.log("Filters by keyboard: Wedding shows the wedding photo and video, Club only the club photo, cleared shows all");

    // Lightbox: Enter opens it on photo A, focus moves inside, arrows move, Tab stays inside, Escape closes.
    await tabTo(page, tile(a.id));
    await page.keyboard.press("Enter");
    const box = page.getByRole("dialog");
    await expect(box).toBeVisible();
    await expect(box.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(box.getByRole("img", { name: capA.en })).toBeVisible();
    const position = box.getByTestId("lightbox-position");
    const first = await position.textContent();
    await page.keyboard.press("ArrowRight");
    await expect(position).not.toHaveText(first!);
    await page.keyboard.press("ArrowLeft");
    await expect(position).toHaveText(first!);
    await expect(box.getByRole("img", { name: capA.en })).toBeVisible();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      expect(await focusInDialog(page), `focus stays in the lightbox after Tab ${i + 1}`).toBe(true);
    }
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Shift+Tab");
      expect(await focusInDialog(page), `focus stays in the lightbox after Shift+Tab ${i + 1}`).toBe(true);
    }
    await expectNoAxeViolations(page);
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    await expect(tile(a.id)).toBeFocused();
    console.log(`Lightbox by keyboard: opened on Enter (${first}), arrows moved, 16 Tab presses stayed inside, Escape closed and focus returned`);

    // The video: nothing from YouTube until Play is pressed, then the privacy-friendly embed.
    await tabTo(page, tile(v.id));
    await page.keyboard.press("Enter");
    await expect(box).toBeVisible();
    await expect(box.getByTestId("video-frame")).toHaveCount(0);
    expect(youtube).toEqual([]);
    await tabTo(page, box.getByRole("button", { name: "Play video" }), 10);
    await page.keyboard.press("Enter");
    const frame = box.getByTestId("video-frame");
    await expect(frame).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ?autoplay=1&rel=0");
    await expect(frame).toHaveAttribute("title", `Video: ${capV.en}`);
    // Focus is on the video area, so Escape still reaches the lightbox; the player is the next Tab stop.
    await expect(box.getByTestId("video-stage")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(frame).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => youtube.length).toBeGreaterThan(0);
    expect(youtube.every((u) => u.startsWith("https://www.youtube-nocookie.com/"))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    console.log("Video: no request to YouTube before Play; after Play an iframe from youtube-nocookie.com only");

    // Macedonian page: Macedonian captions and names.
    await page.goto("/mk/gallery");
    await expect(page.getByTestId("gallery-grid").getByRole("button", { name: capA.mk })).toBeVisible();
    await expect(page.getByTestId("gallery-filters").getByRole("button", { name: "Клуб" })).toBeVisible();

    // --- 6. Home page: the first published items, with the same lightbox.
    await page.goto("/en");
    const home = page.getByTestId("home-gallery");
    await expect(home.locator(`li[data-id="${a.id}"]`)).toBeVisible();
    expect(await home.locator("li[data-id]").count()).toBeLessThanOrEqual(6);
    await home.locator(`li[data-id="${a.id}"] button`).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(home.getByRole("link", { name: "See the whole gallery" })).toHaveAttribute("href", "/en/gallery");
    await expect(page.getByRole("navigation", { name: "Main menu" }).getByRole("link", { name: "Gallery" })).toBeVisible();

    // --- 7. Unpublish removes it from the site; publish brings it back.
    await page.goto("/admin/gallery");
    const cardA = page.locator(`[data-testid="gallery-item"][data-id="${a.id}"]`);
    await cardA.getByRole("button", { name: "Тргни од сајтот" }).click();
    await expect(cardA.getByTestId("gallery-item-state")).toHaveText("Не е објавено");
    await page.goto("/en/gallery");
    await expect(page.getByTestId("gallery-grid").locator(`li[data-id="${a.id}"]`)).toHaveCount(0);
    await expect(page.getByTestId("gallery-grid").locator(`li[data-id="${b.id}"]`)).toBeVisible();
    await page.goto("/admin/gallery");
    await cardA.getByRole("button", { name: "Објави", exact: true }).click();
    await expect(cardA.getByTestId("gallery-item-state")).toHaveText("Објавено");

    // --- 8. Delete each test item in admin: row, then file.
    for (const row of [a, b, v]) {
      const card = page.locator(`[data-testid="gallery-item"][data-id="${row.id}"]`);
      await card.getByRole("button", { name: "Избриши" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Избриши" }).click();
      await expect(card).toHaveCount(0, { timeout: 20_000 });
    }
    expect(await testRows()).toEqual([]);
    expect(await bucketFiles()).toEqual(filesBefore);
    console.log("Deleted in admin: 3 items; their rows and files are gone");
  } finally {
    // Clean-up that also runs when a check failed: test rows (row, then file), then
    // any file this run stored that no row points to.
    for (const row of await testRows()) {
      await adminDb().from("gallery_items").delete().eq("id", row.id);
      if (row.image_path) await adminDb().storage.from(BUCKET).remove([row.image_path]);
    }
    const { data: referenced } = await adminDb().from("gallery_items").select("image_path");
    const keep = new Set((referenced ?? []).map((r) => r.image_path));
    const { data: objects } = await adminDb().storage.from(BUCKET).list("", { limit: 1000 });
    for (const o of objects ?? []) {
      if (filesBefore.includes(o.name) || keep.has(o.name) || !/^[0-9a-f]{32}\.(jpg|png|webp)$/.test(o.name)) continue;
      if (o.created_at && o.created_at >= startedAt) await adminDb().storage.from(BUCKET).remove([o.name]);
    }
    const filesAfter = await bucketFiles();
    const { count: rowsAfter } = await adminDb().from("gallery_items").select("id", { count: "exact", head: true });
    console.log(`Bucket after: ${filesAfter.length} file(s); gallery_items after: ${rowsAfter} row(s)`);
    expect(filesAfter).toEqual(filesBefore);
    expect(rowsAfter).toBe(rowsBefore);
  }
});
