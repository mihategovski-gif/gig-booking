// "Calendar access lost" banner (plan section 7.4, edge case 11). Plain
// server-renderable markup; the admin layout passes in the stored status.
import { calendarRole, type CalendarStatus } from "@/lib/calendar-health";
import { adminT } from "@/lib/admin-view";
import { bookingFormatter } from "@/lib/email-templates";
import type { Settings } from "@/lib/types";

export function CalendarBanner({
  status,
  settings,
  serviceAccountEmail,
}: {
  status: CalendarStatus;
  settings: Pick<Settings, "gigsCalendarId" | "blockingCalendarIds" | "timezone">;
  serviceAccountEmail: string;
}) {
  if (!status.failureKind) return null;
  const role = calendarRole(status.calendarId, settings);
  const permission = adminT(role === "blocking" ? "banner.permBlocking" : role === "gigs" ? "banner.permGigs" : "banner.permUnknown");
  const f = bookingFormatter("mk", { zone: settings.timezone, acts: [] });
  return (
    <div role="alert" data-testid="calendar-banner" className="mb-6 rounded-card border-2 border-accent-2 bg-surface p-5">
      <p className="font-semibold">{adminT("banner.title", { calendar: status.calendarId ?? "?" })}</p>
      <p className="mt-2 text-text-secondary">
        {adminT(status.failureKind === "permission" ? "banner.permission" : "banner.notFound")} {adminT("banner.effect")}
      </p>
      <p className="mt-2 text-text-secondary">{adminT("banner.fix", { serviceAccount: serviceAccountEmail || "?", permission })}</p>
      {status.failingSince && (
        <p className="mt-2 text-sm text-muted">{adminT("banner.since", { time: f.dateAtTime(status.failingSince) })}</p>
      )}
    </div>
  );
}
