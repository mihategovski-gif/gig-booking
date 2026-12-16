// Enquiries for dates that show no free slot (plan section 23, edge case 17):
// "ask anyway". A client sends a question about a date; it is stored with
// status `new`, the artist gets the details and the client an acknowledgement.
//
// An enquiry NEVER holds a slot, never creates a calendar event and has no
// public status page: this module has no booking and no calendar dependency at
// all. The artist answers by their own email or phone; the app sends no
// replies. In admin the artist marks it answered or closed, or turns it into a
// manual gig (lib/admin-bookings.ts, `enquiryId`).
//
// Every dependency is injected so tests can use the test database and a fake
// mailbox.

import { DateTime } from "luxon";
import type { AvailabilityConfig } from "./availability-service";
import { hourOptions } from "./booking-wizard";
import { describeEmailFailure, sendToAdmins, type EmailSender } from "./email";
import { enquiryReceivedEmail, newEnquiryArtistEmail, type Locale } from "./email-templates";
import type { EnquiryRequest } from "./enquiry-request";
import { parseIsoDate } from "./time";
import type { ActId } from "./types";

export type EnquiryStatus = "new" | "answered" | "closed";
export const ENQUIRY_STATUSES: EnquiryStatus[] = ["new", "answered", "closed"];

/** A stored enquiry. */
export interface Enquiry {
  id: string;
  status: EnquiryStatus;
  /** YYYY-MM-DD, artist's timezone. */
  desiredDate: string;
  /** HH:MM, local; null when not given. */
  preferredStart: string | null;
  hours: number | null;
  actIds: ActId[];
  clientName: string;
  email: string;
  phone: string | null;
  message: string | null;
  locale: Locale;
  /** The manual gig made from it ("Create gig"), if any. */
  bookingId: string | null;
  bookingCode: string | null;
  createdAt: DateTime;
}

export interface NewEnquiryRow {
  desiredDate: string;
  preferredStart: string | null;
  hours: number | null;
  actIds: ActId[];
  clientName: string;
  email: string;
  phone: string | null;
  message: string | null;
  locale: Locale;
}

export interface EnquiryStore {
  insert(row: NewEnquiryRow): Promise<Enquiry>;
  /** Every enquiry, newest first. */
  list(): Promise<Enquiry[]>;
  get(id: string): Promise<Enquiry | null>;
  /** false when the enquiry does not exist. */
  setStatus(id: string, status: EnquiryStatus): Promise<boolean>;
  /** "Create gig": stores the gig's id and marks the enquiry answered. false when it does not exist. */
  linkBooking(id: string, bookingId: string): Promise<boolean>;
}

export interface EnquiryServiceDeps {
  store: EnquiryStore;
  loadConfig(): Promise<AvailabilityConfig>;
  sendEmail: EmailSender;
  /** The ADMIN_EMAIL addresses: each receives the artist's notification; none when empty. */
  adminEmails: readonly string[];
  /** Public base URL, no trailing slash. */
  appUrl: string;
  now?: () => DateTime;
  /** Server log. Never given personal data. */
  log?: (line: string) => void;
}

export type CreateEnquiryResult = { ok: true; enquiry: Enquiry } | { ok: false; fieldErrors: Record<string, string[]> };

/**
 * Checks that need the settings: the date is today or later and within the
 * booking horizon (artist's timezone), the acts are offered, and the length is
 * one the booking page offers. Returns field errors, empty when all is well.
 */
export function enquiryFieldErrors(req: Pick<EnquiryRequest, "desiredDate" | "acts" | "hours">, config: AvailabilityConfig, now: DateTime): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const { settings } = config;
  const today = now.setZone(settings.timezone).startOf("day");
  const last = today.plus({ days: settings.horizonDays });
  if (!parseIsoDate(req.desiredDate)) {
    errors.desiredDate = ["Must be a date (YYYY-MM-DD)"];
  } else if (req.desiredDate < today.toISODate()!) {
    errors.desiredDate = ["Must be today or later"];
  } else if (req.desiredDate > last.toISODate()!) {
    errors.desiredDate = [`Must be at most ${settings.horizonDays} days ahead`];
  }
  const offered = new Set(config.acts.filter((a) => a.isActive).map((a) => a.id));
  const unknown = req.acts.filter((a) => !offered.has(a));
  if (unknown.length > 0) errors.acts = [`Not offered: ${unknown.join(", ")}`];
  if (req.hours !== null) {
    const options = hourOptions(settings.minHours, settings.maxHours, settings.durationStepMin);
    if (!options.some((h) => Math.abs(h - req.hours!) < 1e-9)) errors.hours = ["Not an offered length"];
  }
  return errors;
}

export function createEnquiryService(deps: EnquiryServiceDeps) {
  const now = deps.now ?? (() => DateTime.utc());
  const log = deps.log ?? ((line: string) => console.error(line));

  async function email(purpose: string, to: string | null, content: { subject: string; text: string; html: string }, key: string) {
    if (!to) return;
    try {
      await deps.sendEmail({ to, ...content, idempotencyKey: key });
    } catch (error) {
      log(describeEmailFailure(purpose, error));
    }
  }

  return {
    /**
     * Stores a validated enquiry as `new` and emails the artist and the client.
     * Email failures are logged and never fail the enquiry. Throws when the
     * settings or the database cannot be read.
     */
    async create(req: EnquiryRequest): Promise<CreateEnquiryResult> {
      const config = await deps.loadConfig();
      const fieldErrors = enquiryFieldErrors(req, config, now());
      if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };

      // In the settings order, whatever order they were chosen in.
      const order = new Map(config.acts.map((a) => [a.id, a.sortOrder]));
      const actIds = [...req.acts].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));

      const enquiry = await deps.store.insert({
        desiredDate: req.desiredDate,
        preferredStart: req.preferredStart,
        hours: req.hours,
        actIds,
        clientName: req.clientName.trim(),
        email: req.email.trim(),
        phone: req.phone,
        message: req.message,
        locale: req.locale,
      });

      const ctx = {
        appUrl: deps.appUrl,
        zone: config.settings.timezone,
        acts: config.acts,
        contact: { email: config.settings.contactEmail, phone: config.settings.contactPhone },
      };
      await Promise.all([
        sendToAdmins(deps.sendEmail, deps.adminEmails, newEnquiryArtistEmail(enquiry, ctx), `enquiry-${enquiry.id}-artist`, "artist: new enquiry", log),
        email("client: enquiry received", enquiry.email, enquiryReceivedEmail(enquiry, ctx), `enquiry-${enquiry.id}-client`),
      ]);
      return { ok: true, enquiry };
    },

    /** Every enquiry, newest first (admin). */
    list(): Promise<Enquiry[]> {
      return deps.store.list();
    },

    /** Mark answered, or Close. Any status may be set from any other; setting the same one again changes nothing. */
    async setStatus(id: string, status: "answered" | "closed"): Promise<{ ok: true; enquiry: Enquiry } | { ok: false; status: 404; error: "not_found" }> {
      if (!(await deps.store.setStatus(id, status))) return { ok: false, status: 404, error: "not_found" };
      const enquiry = await deps.store.get(id);
      if (!enquiry) return { ok: false, status: 404, error: "not_found" };
      return { ok: true, enquiry };
    },
  };
}

export type EnquiryService = ReturnType<typeof createEnquiryService>;
