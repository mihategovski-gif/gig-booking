// npm run email:check
//
// Sends one short test email to each ADMIN_EMAIL address through the same
// sendEmail() the site uses (Gmail when GMAIL_USER and GMAIL_APP_PASSWORD are
// set, otherwise Resend), and says for each whether it was accepted.
// Every admin address receives the artist's notifications, so each is checked.
// Prints no addresses or keys: it refers to them by position ("admin 2 of 2").
//
// While the sending domain is not verified, Resend delivers only to the address
// of the Resend account itself. Any other ADMIN_EMAIL address is refused, and
// that admin's notifications will not arrive until the domain is verified.
import "../db/env";
import { adminEmailList } from "../../lib/admin-auth";
import { EmailError, gmailConfig, outboxFile, sendEmail } from "../../lib/email";
import { runScript } from "../db/cli";

runScript(async () => {
  const admins = adminEmailList(process.env.ADMIN_EMAIL);
  if (admins.length === 0) throw new Error("ADMIN_EMAIL is missing or empty in .env.local.");
  if (outboxFile()) {
    // Local testing: sendEmail() would only write to the file, which checks nothing about Resend.
    throw new Error(
      "EMAIL_OUTBOX_FILE is set in .env.local, so emails are written to that file, not sent. " +
        "To check sending, remove that line from .env.local (or, in Git Bash, run: EMAIL_OUTBOX_FILE= npm run email:check).",
    );
  }
  const gmail = gmailConfig() !== null;
  const from = process.env.EMAIL_FROM?.trim() ?? "";
  const testSender = /@resend\.dev>?$/i.test(from);
  const provider = gmail ? "Gmail" : "Resend";

  console.log(
    `Sender: ${gmail ? "Gmail (GMAIL_USER, by SMTP)" : testSender ? "Resend's test sender (resend.dev)" : "Resend, your own domain"}`,
  );
  let failed = 0;
  let refused = 0;
  for (const [i, to] of admins.entries()) {
    const label = admins.length === 1 ? "ADMIN_EMAIL" : `admin ${i + 1} of ${admins.length} (ADMIN_EMAIL)`;
    console.log(`Sending one test email to ${label} ...`);
    try {
      await sendEmail({
        to,
        subject: "Тест / Test: gig-booking email",
        text: "Ова е тест-порака од сајтот за резервации. / This is a test email from the booking site.",
        html: "<p>Ова е тест-порака од сајтот за резервации.<br>This is a test email from the booking site.</p>",
      });
      console.log(`  OK    ${provider} accepted the email to ${label}. Check that inbox (and the spam folder).`);
    } catch (error) {
      failed++;
      if (error instanceof EmailError && error.kind === "recipient_not_allowed") {
        refused++;
        console.log(`  FAIL  Resend refused ${label}: the sending domain is not verified.`);
      } else if (error instanceof EmailError) {
        console.log(`  FAIL  ${error.message}`);
      } else {
        console.log("  FAIL  unexpected error");
      }
    }
  }
  if (gmail && failed < admins.length) {
    console.log("");
    console.log("Gmail: the admin whose address is GMAIL_USER may find the test only in Sent or All Mail, not the inbox.");
  }
  if (refused > 0) {
    console.log("");
    console.log("Until the sending domain is verified, Resend only delivers to the address of your Resend");
    console.log("account, so the other admins and every client get nothing. Verify the domain in Resend");
    console.log("(Domains > Add domain) and set EMAIL_FROM to an address on it.");
  }
  if (failed > 0) throw new Error(`Email check failed for ${failed} of ${admins.length} address(es).`);
});
