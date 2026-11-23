// npm run review:demo -- --email you@example.com [--en]
//
// Creates ONE test gig, accepted and over two days ago, with you as the
// client, so you can try leaving a review yourself (the site cannot make a
// past gig until manual gigs exist, milestone 9). Then:
//
//   npm run cron:hourly                   sends you the review-request email (real email)
//   open the link, leave a review         the artist ("new review") email goes to ADMIN_EMAIL
//   /admin/reviews: Approve               the review appears on /mk/reviews and /mk
//   npm run booking:delete -- <CODE>      deletes the test gig and its review
//
// Until the sending domain is verified in Resend, use the Resend account's own
// address, or the email is not delivered. Writes one booking row and its acts
// through the Supabase secret key; no calendar event (the gig is over). Prints
// the code only.
import "../db/env";
import { DateTime } from "luxon";
import { runScript } from "../db/cli";
import { adminDb } from "../bookings/booking-tools";
import { generateBookingCode } from "../../lib/bookings";

function argValue(name: string): string | null {
  const i = process.argv.indexOf(name);
  if (i === -1) return null;
  const value = process.argv[i + 1];
  return value && !value.startsWith("--") ? value.trim() : null;
}

runScript(async () => {
  const email = argValue("--email");
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Give the address to send the review request to: npm run review:demo -- --email you@example.com");
  }
  const locale = process.argv.includes("--en") ? "en" : "mk";
  const end = DateTime.utc().minus({ days: 2 }).startOf("hour");
  const start = end.minus({ hours: 3 });
  const code = generateBookingCode();

  const { data, error } = await adminDb()
    .from("bookings")
    .insert({
      code,
      status: "accepted",
      starts_at: start.toISO(),
      ends_at: end.toISO(),
      block_range: `[${start.toISO()},${end.toISO()})`,
      expires_at: start.toISO(),
      decided_at: start.minus({ days: 14 }).toISO(),
      client_name: locale === "mk" ? "Ана Тестова" : "Ana Testova",
      email,
      phone: "070000000",
      event_type: locale === "mk" ? "Тест свирка" : "Test gig",
      venue_name: locale === "mk" ? "Тест место" : "Test venue",
      venue_address: locale === "mk" ? "Тест адреса" : "Test address",
      locale,
      created_at: start.minus({ days: 20 }).toISO(),
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`Could not create the test gig: ${error?.message ?? "no row"}`);
  const acts = await adminDb().from("booking_acts").insert([{ booking_id: data.id, act_id: "dj" }, { booking_id: data.id, act_id: "piano" }]);
  if (acts.error) {
    await adminDb().from("bookings").delete().eq("id", data.id);
    throw new Error(`Could not add the acts, so the test gig was removed again: ${acts.error.message}`);
  }

  console.log(`Created test gig ${code}: DJ + piano, accepted, ended ${end.setZone("Europe/Skopje").toFormat("dd.MM.yyyy HH:mm")} (${locale}).`);
  console.log("");
  console.log("Next:");
  console.log("  1. npm run cron:hourly                (emails you the review link: \"4. Send review requests: 1 sent\")");
  console.log("  2. Open the link in the email with `npm run dev` running, and leave a review.");
  console.log("  3. http://localhost:3000/admin/reviews: Approve. Then see http://localhost:3000/mk/reviews and /mk.");
  console.log(`  4. npm run booking:delete -- ${code}   (deletes the test gig and its review)`);
});
