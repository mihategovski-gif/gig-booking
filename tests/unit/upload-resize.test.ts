// Photo uploads shrunk in the browser (milestone 12): the sizes and encodings
// the admin form tries, and that the largest file it can send stays well
// under Netlify's body limit. The canvas part runs in a real browser in
// tests/e2e/gallery-live.spec.ts (an 8 MB photo).
import { describe, expect, it } from "vitest";
import { MAX_IMAGE_SIDE, sniffImageType as serverSniff } from "@/lib/gallery";
import { MULTIPART_OVERHEAD } from "@/lib/gallery-api";
import { sniffImageType } from "@/lib/image-type";
import {
  encodingLadder,
  fitInside,
  HOST_BODY_LIMIT_BYTES,
  MIN_SIDE,
  sizeSteps,
  UPLOAD_BUDGET_BYTES,
  UPLOAD_MAX_SIDE,
} from "@/lib/upload-resize";

describe("size budget", () => {
  it("the largest file sent, with the form around it, stays well under Netlify's ~4.5 MB", () => {
    expect(UPLOAD_BUDGET_BYTES).toBe(3.5 * 1024 * 1024);
    expect(UPLOAD_BUDGET_BYTES + MULTIPART_OVERHEAD).toBeLessThan(HOST_BODY_LIMIT_BYTES);
    // Netlify's 6 MB is counted after base64 (4/3 bigger).
    expect(((UPLOAD_BUDGET_BYTES + MULTIPART_OVERHEAD) * 4) / 3).toBeLessThan(6 * 1024 * 1024);
  });

  it("the browser resizes to the same 2000 px as the server", () => {
    expect(UPLOAD_MAX_SIDE).toBe(MAX_IMAGE_SIDE);
  });

  it("the browser and the server recognise the same file types", () => {
    expect(serverSniff).toBe(sniffImageType);
  });
});

describe("fitInside", () => {
  it("fits the longest side into 2000 px and keeps the shape", () => {
    expect(fitInside(6000, 4000)).toEqual({ width: 2000, height: 1333 });
    expect(fitInside(4000, 6000)).toEqual({ width: 1333, height: 2000 });
    expect(fitInside(8160, 6120)).toEqual({ width: 2000, height: 1500 });
    expect(fitInside(3000, 3000)).toEqual({ width: 2000, height: 2000 });
  });

  it("never enlarges a small photo", () => {
    expect(fitInside(1200, 800)).toEqual({ width: 1200, height: 800 });
    expect(fitInside(2000, 10)).toEqual({ width: 2000, height: 10 });
  });

  it("keeps at least one pixel on a very thin image, and refuses an image with no size", () => {
    expect(fitInside(40000, 10)).toEqual({ width: 2000, height: 1 });
    expect(() => fitInside(0, 100)).toThrow();
  });
});

describe("sizeSteps", () => {
  it("starts at the 2000 px fit and gets smaller down to about 640 px", () => {
    const steps = sizeSteps(6000, 4000);
    expect(steps[0]).toEqual({ width: 2000, height: 1333 });
    expect(steps).toEqual([
      { width: 2000, height: 1333 },
      { width: 1500, height: 1000 },
      { width: 1125, height: 750 },
      { width: 844, height: 563 },
    ]);
    for (const s of steps) expect(Math.max(s.width, s.height)).toBeGreaterThanOrEqual(MIN_SIDE);
  });

  it("a small photo is tried at its own size first", () => {
    expect(sizeSteps(800, 600)[0]).toEqual({ width: 800, height: 600 });
    expect(sizeSteps(500, 400)).toEqual([{ width: 500, height: 400 }]);
  });
});

describe("encodingLadder", () => {
  it("JPEG stays JPEG, at lower and lower quality", () => {
    const ladder = encodingLadder("jpeg", true);
    expect(ladder.every((e) => e.type === "image/jpeg")).toBe(true);
    expect(ladder.map((e) => e.quality)).toEqual([0.9, 0.82, 0.72, 0.6]);
  });

  it("PNG stays PNG when it fits, then WebP (keeps transparency); JPEG only for opaque images", () => {
    expect(encodingLadder("png", false).map((e) => e.type)).toEqual(["image/png", "image/webp", "image/webp", "image/webp"]);
    expect(encodingLadder("png", true).map((e) => e.type)).toEqual(["image/png", "image/webp", "image/webp", "image/webp", "image/jpeg", "image/jpeg"]);
  });

  it("WebP stays WebP; PNG is the fallback for browsers that cannot write WebP", () => {
    expect(encodingLadder("webp", false).map((e) => e.type)).toEqual(["image/webp", "image/webp", "image/webp", "image/png"]);
    expect(encodingLadder("webp", true).at(-1)).toEqual({ type: "image/png" });
  });

  it("never offers a type the server refuses", () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      for (const opaque of [true, false]) {
        for (const e of encodingLadder(format, opaque)) expect(["image/jpeg", "image/png", "image/webp"]).toContain(e.type);
      }
    }
  });
});
