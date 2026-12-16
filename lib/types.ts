// Shared domain types. These mirror the database tables in
// supabase/migrations/0001_init.sql, in camelCase.

/** Video sites the gallery can embed (lib/gallery.ts knows each one's private embed address). */
export const VIDEO_HOSTS = ["youtube", "vimeo"] as const;
export type VideoHost = (typeof VIDEO_HOSTS)[number];

/** Act identifier, for example "piano" (acts.id). */
export type ActId = string;

/** The single settings row (plan section 4). */
export interface Settings {
  /** IANA zone, for example "Europe/Skopje". */
  timezone: string;
  /** Spacing between offered start times, in minutes (15, 30 or 60). */
  slotStepMin: number;
  /** Step between allowed gig lengths, in minutes (30 or 60). */
  durationStepMin: number;
  minHours: number;
  maxHours: number;
  /** Earliest bookable start, measured from now. */
  minNoticeHours: number;
  /** Latest bookable date, in days after today (artist's timezone). */
  horizonDays: number;
  pendingExpiryHours: number;
  reviewLinkDays: number;
  /** Months after the gig that declined, expired and cancelled requests are kept (section 12, task 5). */
  retentionMonths: number;
  /** Months after it was received that a closed enquiry is kept (section 12, task 6). */
  enquiryRetentionMonths: number;
  /** Largest photo upload, in MB (section 21, "[DEFAULT] 8 MB"). */
  galleryMaxUploadMb: number;
  /** Video sites gallery links may point to (section 21, "[DEFAULT] YouTube and Vimeo"). */
  videoHosts: VideoHost[];
  blockingCalendarIds: string[];
  gigsCalendarId: string | null;
  socialLinks: Record<string, string>;
  serviceArea: string;
  /** A client may cancel or reschedule online while the gig is at least this many calendar days away (section 24). */
  clientChangeDays: number;
  /** Shown to clients and used as Reply-To on client emails; null when not set. */
  contactEmail: string | null;
  /** Shown to clients where they are asked to get in touch; null when not set. */
  contactPhone: string | null;
}

/** One row of bookable_hours. Times are local wall-clock "HH:MM" or "HH:MM:SS". */
export interface BookableHours {
  /** ISO weekday: 1 = Monday ... 7 = Sunday. */
  weekday: number;
  opensAt: string;
  /** closesAt <= opensAt means the window runs past midnight into the next day. */
  closesAt: string;
  isClosed: boolean;
}

/** One row of acts. */
export interface Act {
  id: ActId;
  nameMk: string;
  nameEn: string;
  descriptionMk: string;
  descriptionEn: string;
  setupMin: number;
  teardownMin: number;
  isActive: boolean;
  sortOrder: number;
}
