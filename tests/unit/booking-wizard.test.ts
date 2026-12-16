import { DateTime } from "luxon";
import { describe, expect, it } from "vitest";
import { bookingRequestSchema, invalidDetailFields } from "@/lib/booking-request";
import {
  addMonths,
  defaultHours,
  hourOptions,
  monthGrid,
  offeredAct,
  toPublicBookingConfig,
} from "@/lib/booking-wizard";
import type { AvailabilityConfig } from "@/lib/availability-service";

const config: AvailabilityConfig = {
  settings: {
    timezone: "Europe/Skopje",
    slotStepMin: 30,
    durationStepMin: 30,
    minHours: 1,
    maxHours: 8,
    minNoticeHours: 48,
    horizonDays: 540,
    pendingExpiryHours: 72,
    reviewLinkDays: 60,
    retentionMonths: 12,
    enquiryRetentionMonths: 12,
    galleryMaxUploadMb: 8,
    videoHosts: ["youtube", "vimeo"],
    blockingCalendarIds: ["private@example.com"],
    gigsCalendarId: "gigs@group.calendar.google.com",
    socialLinks: {},
    serviceArea: "",
    clientChangeDays: 3,
    contactEmail: null,
    contactPhone: null,
  },
  bookableHours: [],
  acts: [
    { id: "piano", nameMk: "Пијано", nameEn: "Piano", descriptionMk: "", descriptionEn: "", setupMin: 30, teardownMin: 15, isActive: true, sortOrder: 1 },
    { id: "sax", nameMk: "Саксофон", nameEn: "Sax", descriptionMk: "", descriptionEn: "", setupMin: 0, teardownMin: 0, isActive: false, sortOrder: 3 },
  ],
};

describe("public booking config", () => {
  it("contains the offered act named for the locale, and no private settings", () => {
    const now = DateTime.fromISO("2026-11-18T23:30:00Z"); // 00:30 on the 19th in Skopje
    const pub = toPublicBookingConfig(config, "mk", now);
    expect(pub.act).toEqual({ id: "piano", name: "Пијано" });
    expect(toPublicBookingConfig(config, "en", now).act).toEqual({ id: "piano", name: "Piano" });
    expect(pub.firstDate).toBe("2026-11-19");
    expect(pub.lastDate).toBe("2028-05-12");
    expect(pub.hourOptions[0]).toBe(1);
    expect(pub.hourOptions.at(-1)).toBe(8);
    expect(pub.defaultHours).toBe(4);
    const json = JSON.stringify(pub);
    expect(json).not.toContain("calendar");
    expect(json).not.toContain("example.com");
    expect(json).not.toContain("setup");
  });

  it("lists lengths in the length step", () => {
    expect(hourOptions(1, 3, 30)).toEqual([1, 1.5, 2, 2.5, 3]);
    expect(hourOptions(2, 6, 60)).toEqual([2, 3, 4, 5, 6]);
  });

  it("defaults to the length closest to 4 hours", () => {
    expect(defaultHours([1, 2, 3])).toBe(3);
    expect(defaultHours([5, 6])).toBe(5);
    expect(defaultHours([1, 1.5, 2, 4, 8])).toBe(4);
  });
});

describe("offered act (piano only, no choice of act)", () => {
  it("is the first active act in settings order", () => {
    expect(offeredAct(config.acts)?.id).toBe("piano");
    // An inactive act is never offered, even when it comes first.
    const saxFirst = config.acts.map((a) => (a.id === "sax" ? { ...a, sortOrder: 0 } : a));
    expect(offeredAct(saxFirst)?.id).toBe("piano");
  });
  it("is null when no act is active, so the book page offers nothing", () => {
    const none = config.acts.map((a) => ({ ...a, isActive: false }));
    expect(offeredAct(none)).toBeNull();
    expect(toPublicBookingConfig({ ...config, acts: none }, "mk", DateTime.fromISO("2026-11-18T12:00:00Z")).act).toBeNull();
  });
});

describe("month grid", () => {
  it("starts weeks on Monday and pads with empty cells", () => {
    // 1 November 2026 is a Sunday.
    const weeks = monthGrid("2026-11");
    expect(weeks[0]).toEqual([null, null, null, null, null, null, "2026-11-01"]);
    expect(weeks.at(-1)).toEqual(["2026-11-30", null, null, null, null, null, null]);
    expect(weeks.flat().filter(Boolean)).toHaveLength(30);
  });
  it("handles February and leap years", () => {
    expect(monthGrid("2028-02").flat().filter(Boolean)).toHaveLength(29);
    // 1 February 2027 is a Monday: no padding at the start.
    expect(monthGrid("2027-02")[0][0]).toBe("2027-02-01");
  });
  it("moves between months across a year end", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
  });
});

describe("booking request schema", () => {
  const valid = {
    acts: ["piano"],
    hours: 4,
    start: "2027-06-12T18:00:00Z",
    clientName: "Ана Петровска",
    email: "ana@example.com",
    phone: "+389 70 123 456",
    eventType: "Свадба",
    venueName: "Хотел",
    venueAddress: "Улица 1, Скопје",
    guests: 180,
    notes: "",
    locale: "mk",
    consent: true,
    website: "",
  };

  it("accepts the example body from the plan", () => {
    expect(bookingRequestSchema.safeParse(valid).success).toBe(true);
    expect(bookingRequestSchema.safeParse({ ...valid, guests: null, notes: undefined }).success).toBe(true);
  });

  it("names each detail field that is wrong", () => {
    const result = bookingRequestSchema.safeParse({
      ...valid,
      clientName: "  ",
      email: "not-an-email",
      phone: "123",
      guests: 2.5,
      consent: false,
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    const fieldErrors = result.error.flatten().fieldErrors;
    expect(invalidDetailFields(fieldErrors)).toEqual(["clientName", "email", "phone", "guests", "consent"]);
  });

  it("refuses no acts, repeated acts and a local start time", () => {
    expect(bookingRequestSchema.safeParse({ ...valid, acts: [] }).success).toBe(false);
    expect(bookingRequestSchema.safeParse({ ...valid, acts: ["piano", "piano"] }).success).toBe(false);
    expect(bookingRequestSchema.safeParse({ ...valid, start: "2027-06-12T20:00:00+02:00" }).success).toBe(false);
  });

  it("refuses text over the database limits", () => {
    expect(bookingRequestSchema.safeParse({ ...valid, notes: "x".repeat(2001) }).success).toBe(false);
    expect(bookingRequestSchema.safeParse({ ...valid, eventType: "x".repeat(81) }).success).toBe(false);
  });
});
