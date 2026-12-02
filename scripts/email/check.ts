// npm run email:check
//
// Sends one short test email to the first ADMIN_EMAIL address through the same sendEmail() the
// site uses, and says whether Resend accepted it. Prints no addresses or keys.
//
// While the sending domain is not verified, Resend delivers only to the address
// of the Resend account itself. If ADMIN_EMAIL is a different address, this
// check reports that, and the artist's notifications will not arrive until the
// domain is verified.
import "../db/env";
import { notificationEmail } from "../../lib/admin-auth";
import { EmailError, sendEmail } from "../../lib/email";
import { runScript } from "../db/cli";

runScript(async () => {
  // Notifications go to the first ADMIN_EMAIL address, so that is the one checked.
  const to = notificationEmail(process.env.ADMIN_EMAIL);
  if (!to) throw new Error("ADMIN_EMAIL is missing or empty in .env.local.");
  const from = process.env.EMAIL_FROM?.trim() ?? "";
  const testSender = /@resend\.dev>?$/i.test(from);

  console.log(`Sender: ${testSender ? "Resend's test sender (resend.dev)" : "your own domain"}`);
  console.log("Sending one test email to ADMIN_EMAIL ...");
  try {
    await sendEmail({
      to,
      subject: "Тест / Test: gig-booking email",
      text: "Ова е тест-порака од сајтот за резервации. / This is a test email from the booking site.",
      html: "<p>Ова е тест-порака од сајтот за резервации.<br>This is a test email from the booking site.</p>",
    });
    console.log("  OK    Resend accepted the email to ADMIN_EMAIL. Check that inbox (and the spam folder).");
  } catch (error) {
    if (error instanceof EmailError && error.kind === "recipient_not_allowed") {
      console.log("  FAIL  Resend refused ADMIN_EMAIL: the sending domain is not verified, so Resend only");
      console.log("        delivers to the address of your Resend account. Either verify the domain in Resend");
      console.log("        (Domains > Add domain) and set EMAIL_FROM to an address on it, or use the Resend");
      console.log("        account's address as ADMIN_EMAIL while testing.");
    } else if (error instanceof EmailError) {
      console.log(`  FAIL  ${error.message}`);
    }
    throw new Error("Email check failed.");
  }
});
