// Admin settings (plan sections 4 and 9.3): everything editable in
// /admin/settings, its validation (Zod) and its storage interface.

import { IANAZone } from "luxon";
import { z } from "zod";
import { VIDEO_HOSTS, type Act, type BookableHours, type Settings } from "./types";

export interface AdminSettings {
  settings: Settings;
  bookableHours: BookableHours[];
  acts: Act[];
}

export interface SettingsStore {
  load(): Promise<AdminSettings>;
  /** update_admin_settings (migrations 0005, 0006, 0009, 0010 and 0012): one transaction. */
  save(input: AdminSettingsInput): Promise<void>;
}

/** Calendar IDs look like email addresses: name@gmail.com, ...@group.calendar.google.com */
export const CALENDAR_ID = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The contact email shown to clients (plan section 24). */
const CONTACT_EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

const halfHours = (label: string) =>
  z
    .number()
    .min(0.5, `${label} must be at least 0.5 hours`)
    .max(24, `${label} must be at most 24 hours`)
    .refine((h) => Number.isInteger(h * 2), `${label} must be in steps of 0.5 hours`);

const int = (min: number, max: number) => z.number().int("Must be a whole number").min(min).max(max);

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => {
    try {
      return new URL(u).protocol === "https:";
    } catch {
      return false;
    }
  }, "Must be a full https:// address");

export const adminSettingsSchema = z
  .object({
    settings: z.object({
      timezone: z.string().trim().refine((tz) => IANAZone.isValidZone(tz), "Unknown timezone"),
      slotStepMin: z.union([z.literal(15), z.literal(30), z.literal(60)]),
      durationStepMin: z.union([z.literal(30), z.literal(60)]),
      minHours: halfHours("Shortest gig"),
      maxHours: halfHours("Longest gig"),
      minNoticeHours: int(0, 8760),
      horizonDays: int(1, 1095),
      pendingExpiryHours: int(1, 720),
      reviewLinkDays: int(1, 365),
      retentionMonths: int(1, 120),
      enquiryRetentionMonths: int(1, 120),
      galleryMaxUploadMb: int(1, 20),
      videoHosts: z
        .array(z.enum(VIDEO_HOSTS))
        .max(VIDEO_HOSTS.length)
        .refine((hosts) => new Set(hosts).size === hosts.length, "A video site is listed twice"),
      blockingCalendarIds: z
        .array(z.string().trim().regex(CALENDAR_ID, "Not a calendar ID (it looks like an email address)"))
        .max(10)
        .refine((ids) => new Set(ids).size === ids.length, "A calendar is listed twice"),
      gigsCalendarId: z
        .string()
        .trim()
        .refine((id) => id === "" || CALENDAR_ID.test(id), "Not a calendar ID (it looks like an email address)")
        .transform((id) => (id === "" ? null : id)),
      /** Platform name to URL. Rows with an empty URL are dropped (not shown). */
      socialLinks: z
        .array(z.object({ platform: z.string().trim().min(1, "Name the platform").max(40), url: z.union([z.literal(""), httpsUrl]) }))
        .max(12),
      serviceArea: z.string().trim().max(80),
      clientChangeDays: int(0, 60),
      contactEmail: z
        .string()
        .trim()
        .max(200)
        .refine((e) => e === "" || CONTACT_EMAIL.test(e), "Not an email address")
        .transform((e) => (e === "" ? null : e)),
      contactPhone: z
        .string()
        .trim()
        .max(40)
        .refine((p) => p === "" || p.length >= 3, "At least 3 characters")
        .transform((p) => (p === "" ? null : p)),
    }),
    bookableHours: z
      .array(
        z.object({
          weekday: z.number().int().min(1).max(7),
          opensAt: z.string().regex(TIME, "Use HH:MM"),
          closesAt: z.string().regex(TIME, "Use HH:MM"),
          isClosed: z.boolean(),
        }),
      )
      .length(7)
      .refine((rows) => new Set(rows.map((r) => r.weekday)).size === 7, "One row per weekday"),
    acts: z
      .array(
        z.object({
          id: z.string().regex(/^[a-z][a-z0-9_]*$/),
          nameMk: z.string().trim().min(1, "Required").max(60),
          nameEn: z.string().trim().min(1, "Required").max(60),
          descriptionMk: z.string().trim().max(2000),
          descriptionEn: z.string().trim().max(2000),
          setupMin: int(0, 600),
          teardownMin: int(0, 600),
          isActive: z.boolean(),
          sortOrder: int(0, 100),
        }),
      )
      .min(1)
      .refine((acts) => new Set(acts.map((a) => a.id)).size === acts.length, "An act is listed twice")
      .refine((acts) => acts.some((a) => a.isActive), "At least one act must be active"),
  })
  .superRefine((v, ctx) => {
    if (v.settings.maxHours < v.settings.minHours) {
      ctx.addIssue({ code: "custom", path: ["settings", "maxHours"], message: "The longest gig must not be shorter than the shortest" });
    }
    const gigs = v.settings.gigsCalendarId;
    if (gigs && v.settings.blockingCalendarIds.includes(gigs)) {
      ctx.addIssue({
        code: "custom",
        path: ["settings", "gigsCalendarId"],
        message: "The Gigs calendar must be a separate calendar, not one of the blocking calendars",
      });
    }
    const platforms = v.settings.socialLinks.filter((l) => l.url).map((l) => l.platform.toLowerCase());
    if (new Set(platforms).size !== platforms.length) {
      ctx.addIssue({ code: "custom", path: ["settings", "socialLinks"], message: "A platform is listed twice" });
    }
  });

export type AdminSettingsInput = z.output<typeof adminSettingsSchema>;

/** Social links as stored: { platform: url }, without empty URLs. */
export function socialLinksRecord(rows: { platform: string; url: string }[]): Record<string, string> {
  return Object.fromEntries(rows.filter((r) => r.url).map((r) => [r.platform, r.url]));
}

/** The settings as the settings form edits them (times as HH:MM, social links as rows). */
export function toSettingsForm(s: AdminSettings) {
  return {
    settings: {
      timezone: s.settings.timezone,
      slotStepMin: s.settings.slotStepMin,
      durationStepMin: s.settings.durationStepMin,
      minHours: s.settings.minHours,
      maxHours: s.settings.maxHours,
      minNoticeHours: s.settings.minNoticeHours,
      horizonDays: s.settings.horizonDays,
      pendingExpiryHours: s.settings.pendingExpiryHours,
      reviewLinkDays: s.settings.reviewLinkDays,
      retentionMonths: s.settings.retentionMonths,
      enquiryRetentionMonths: s.settings.enquiryRetentionMonths,
      galleryMaxUploadMb: s.settings.galleryMaxUploadMb,
      videoHosts: [...s.settings.videoHosts],
      blockingCalendarIds: s.settings.blockingCalendarIds,
      gigsCalendarId: s.settings.gigsCalendarId ?? "",
      socialLinks: Object.entries(s.settings.socialLinks).map(([platform, url]) => ({ platform, url: String(url) })),
      serviceArea: s.settings.serviceArea,
      clientChangeDays: s.settings.clientChangeDays,
      contactEmail: s.settings.contactEmail ?? "",
      contactPhone: s.settings.contactPhone ?? "",
    },
    bookableHours: [...s.bookableHours]
      .sort((a, b) => a.weekday - b.weekday)
      .map((h) => ({ weekday: h.weekday, opensAt: h.opensAt.slice(0, 5), closesAt: h.closesAt.slice(0, 5), isClosed: h.isClosed })),
    acts: [...s.acts]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((a) => ({
        id: a.id,
        nameMk: a.nameMk,
        nameEn: a.nameEn,
        descriptionMk: a.descriptionMk,
        descriptionEn: a.descriptionEn,
        setupMin: a.setupMin,
        teardownMin: a.teardownMin,
        isActive: a.isActive,
        sortOrder: a.sortOrder,
      })),
  };
}

export type SettingsForm = ReturnType<typeof toSettingsForm>;

/** Arguments of update_admin_settings (migration 0005), snake_case jsonb. */
export function updateSettingsArgs(input: AdminSettingsInput) {
  const s = input.settings;
  return {
    p_settings: {
      timezone: s.timezone,
      slot_step_min: s.slotStepMin,
      duration_step_min: s.durationStepMin,
      min_hours: s.minHours,
      max_hours: s.maxHours,
      min_notice_hours: s.minNoticeHours,
      horizon_days: s.horizonDays,
      pending_expiry_hours: s.pendingExpiryHours,
      review_link_days: s.reviewLinkDays,
      retention_months: s.retentionMonths,
      enquiry_retention_months: s.enquiryRetentionMonths,
      gallery_max_upload_mb: s.galleryMaxUploadMb,
      video_hosts: s.videoHosts,
      blocking_calendar_ids: s.blockingCalendarIds,
      gigs_calendar_id: s.gigsCalendarId ?? "",
      social_links: socialLinksRecord(s.socialLinks),
      service_area: s.serviceArea,
      client_change_days: s.clientChangeDays,
      contact_email: s.contactEmail ?? "",
      contact_phone: s.contactPhone ?? "",
    },
    p_hours: input.bookableHours.map((h) => ({ weekday: h.weekday, opens_at: h.opensAt, closes_at: h.closesAt, is_closed: h.isClosed })),
    p_acts: input.acts.map((a) => ({
      id: a.id,
      name_mk: a.nameMk,
      name_en: a.nameEn,
      description_mk: a.descriptionMk,
      description_en: a.descriptionEn,
      setup_min: a.setupMin,
      teardown_min: a.teardownMin,
      is_active: a.isActive,
      sort_order: a.sortOrder,
    })),
  };
}
