// Real dependencies of the enquiry service: Supabase (secret key) and Resend.
// No Google Calendar: an enquiry never creates a calendar event.
import "server-only";
import { notificationEmail } from "./admin-auth";
import { appUrl, supabaseAvailabilityData } from "./availability-data";
import { db } from "./db";
import { mapEnquiryRow } from "./db-mappers";
import { sendEmail } from "./email";
import { createEnquiryService, type EnquiryService, type EnquiryStore } from "./enquiries";

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Could not ${what}${error ? `: ${error.message}` : ""}`);
}

const SELECT = "*, booking:bookings(code)";
type Row = Record<string, unknown>;

export const supabaseEnquiryStore: EnquiryStore = {
  async insert(row) {
    const { data, error } = await db()
      .from("enquiries")
      .insert({
        desired_date: row.desiredDate,
        preferred_start: row.preferredStart,
        hours: row.hours,
        act_ids: row.actIds,
        client_name: row.clientName,
        email: row.email,
        phone: row.phone,
        message: row.message,
        locale: row.locale,
      })
      .select(SELECT)
      .single();
    if (error || !data) fail("save the enquiry", error);
    return mapEnquiryRow(data as Row);
  },

  async list() {
    const { data, error } = await db().from("enquiries").select(SELECT).order("created_at", { ascending: false });
    if (error) fail("read enquiries", error);
    return ((data ?? []) as Row[]).map(mapEnquiryRow);
  },

  async get(id) {
    const { data, error } = await db().from("enquiries").select(SELECT).eq("id", id).maybeSingle();
    if (error) fail("read the enquiry", error);
    return data ? mapEnquiryRow(data as Row) : null;
  },

  async setStatus(id, status) {
    const { data, error } = await db().from("enquiries").update({ status }).eq("id", id).select("id");
    if (error) fail("update the enquiry", error);
    return (data ?? []).length === 1;
  },

  async linkBooking(id, bookingId) {
    const { data, error } = await db().from("enquiries").update({ booking_id: bookingId, status: "answered" }).eq("id", id).select("id");
    if (error) fail("link the enquiry to the gig", error);
    return (data ?? []).length === 1;
  },
};

let service: EnquiryService | null = null;

export function enquiryService(): EnquiryService {
  service ??= createEnquiryService({
    store: supabaseEnquiryStore,
    loadConfig: () => supabaseAvailabilityData.loadConfig(),
    sendEmail: (message) => sendEmail(message),
    adminEmail: notificationEmail(process.env.ADMIN_EMAIL),
    appUrl: appUrl(),
  });
  return service;
}

/** Number of enquiries with status `new` (sidebar count). */
export async function newEnquiryCount(): Promise<number> {
  const { count, error } = await db().from("enquiries").select("id", { count: "exact", head: true }).eq("status", "new");
  if (error) fail("count enquiries", error);
  return count ?? 0;
}
