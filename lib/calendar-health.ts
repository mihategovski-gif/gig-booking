// "Calendar access lost" (plan section 7.4, edge case 11).
//
// When Google refuses to read a calendar because of its sharing (permission
// or not found), the failure is recorded in the database (calendar_status,
// migration 0005), which shows the admin banner, and the artist is emailed at
// most once a day. The database decides who sends the email, so several server
// instances failing at the same moment still send one. A successful read
// clears the banner. The public site meanwhile shows "Availability can't be
// loaded right now" (availability returns 503).
//
// Other failures (network, Google outage, a wrong service account key) do not
// trigger the email: re-sharing a calendar would not fix them.

import { DateTime } from "luxon";
import type { CalendarHealth } from "./availability-service";
import type { CalendarError } from "./calendar";
import { sendToAdmins, type EmailSender } from "./email";
import { calendarAccessLostEmail } from "./email-templates";
import type { Settings } from "./types";

export type AccessFailureKind = "permission" | "not_found";

export interface CalendarStatus {
  /** null while every calendar can be read. */
  failureKind: AccessFailureKind | null;
  calendarId: string | null;
  failingSince: DateTime | null;
  lastFailureAt: DateTime | null;
}

export interface CalendarStatusStore {
  /** Records a failure; true when the caller should email the artist (none in the last 24 hours). */
  recordFailure(kind: AccessFailureKind, calendarId: string | null, now: DateTime): Promise<boolean>;
  recordOk(now: DateTime): Promise<void>;
  get(): Promise<CalendarStatus>;
}

export function isAccessFailure(kind: string): kind is AccessFailureKind {
  return kind === "permission" || kind === "not_found";
}

/** Which permission the failed calendar needs, from the settings. */
export function calendarRole(calendarId: string | null, settings: Pick<Settings, "gigsCalendarId" | "blockingCalendarIds">) {
  if (!calendarId) return null;
  if (settings.gigsCalendarId?.trim() === calendarId) return "gigs" as const;
  if (settings.blockingCalendarIds.some((id) => id.trim() === calendarId)) return "blocking" as const;
  return null;
}

export function createCalendarHealth(deps: {
  store: CalendarStatusStore;
  sendEmail: EmailSender;
  /** The ADMIN_EMAIL addresses: each receives the alert; none when empty. */
  adminEmails: readonly string[];
  appUrl: string;
  serviceAccountEmail: string;
  now?: () => DateTime;
  log?: (line: string) => void;
}): CalendarHealth {
  const now = deps.now ?? (() => DateTime.utc());
  const log = deps.log ?? ((line: string) => console.error(line));

  return {
    async ok() {
      try {
        await deps.store.recordOk(now());
      } catch {
        log("calendar status: could not record a good read");
      }
    },

    async failed(error: CalendarError, settings: Settings) {
      if (!isAccessFailure(error.kind)) return;
      const at = now();
      const calendarId = error.calendarId ?? null;
      let send: boolean;
      try {
        send = await deps.store.recordFailure(error.kind, calendarId, at);
      } catch {
        log(`calendar status: could not record a ${error.kind} failure`);
        return;
      }
      if (!send || deps.adminEmails.length === 0) return;
      const sent = await sendToAdmins(
        deps.sendEmail,
        deps.adminEmails,
        calendarAccessLostEmail({
          appUrl: deps.appUrl,
          kind: error.kind,
          calendarId,
          role: calendarRole(calendarId, settings),
          serviceAccountEmail: deps.serviceAccountEmail,
        }),
        `calendar-access-lost-${at.toUTC().toFormat("yyyyLLddHHmm")}`,
        "artist: calendar access lost",
        log,
      );
      if (sent > 0) log(`calendar status: ${error.kind} failure, ${sent} of ${deps.adminEmails.length} admin(s) emailed`);
    },
  };
}
