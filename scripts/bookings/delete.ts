// npm run booking:delete -- <CODE> [<CODE> ...]
//
// Removes test bookings by their code (shown in the confirmation email and the
// status page address), together with their events on the Gigs calendar.
// Meant for test requests until admin can decline them (milestone 6). A real
// request should be declined or cancelled in admin instead, so the client is told.
import { runScript } from "../db/cli";
import { deleteBookingByCode } from "./booking-tools";

runScript(async () => {
  const codes = process.argv.slice(2).map((c) => c.trim().toUpperCase()).filter(Boolean);
  if (codes.length === 0) throw new Error("Give at least one booking code: npm run booking:delete -- K7M2Q9XWTA");
  for (const code of codes) {
    const r = await deleteBookingByCode(code);
    console.log(
      r.found
        ? `${code}: deleted (was ${r.status}, gig start ${r.startsAt}); ${r.eventsDeleted} Gigs calendar event(s) deleted`
        : `${code}: no booking with this code`,
    );
  }
});
