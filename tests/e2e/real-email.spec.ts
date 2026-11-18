// SENDS REAL EMAILS. Runs only with `npm run test:e2e:real-email`; the normal
// `npm run test:e2e` skips this file and records emails instead of sending them.
//
// One booking request (client address = ADMIN_EMAIL, the only address Resend
// delivers to until the domain is verified), accepted by the artist in admin.
// Three emails arrive at ADMIN_EMAIL:
//   1. "Ново барање: Пијано · ..."                    (artist: new request)
//   2. "Вашето барање е примено · ..."                (client: request received)
//   3. "Вашата резервација е потврдена · ..."         (client: accepted, with the message)
// The booking and its Gigs calendar event are deleted at the end.
import { expect, test } from "@playwright/test";
import { DateTime } from "luxon";
import { appEventsFor, deleteBookingByCode, findBooking, gigsCalendarId } from "../../scripts/bookings/booking-tools";
import { ADMIN_EMAIL, freeDate, REAL_EMAIL, signInAsAdmin } from "./helpers";

test.skip(!REAL_EMAIL, "Sends real emails: run it with npm run test:e2e:real-email");
test.skip(!ADMIN_EMAIL, "ADMIN_EMAIL is needed");
test.setTimeout(180_000);

test("sends real emails: a booking request and its acceptance reach ADMIN_EMAIL", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Runs once");
  let code: string | null = null;
  try {
    const month = DateTime.now().setZone("Europe/Skopje").plus({ months: 5 }).toFormat("yyyy-MM");
    const { slots } = await freeDate(request, month, { hours: 1, acts: "piano" }, 1);
    const res = await request.post("/api/bookings", {
      data: {
        acts: ["piano"],
        hours: 1,
        start: slots[0].start,
        clientName: "Real email test (deleted after the test)",
        email: ADMIN_EMAIL,
        phone: "070000000",
        eventType: "Real email test",
        venueName: "Test venue",
        venueAddress: "Test address",
        locale: "mk",
        consent: true,
        website: "",
      },
    });
    expect(res.status(), await res.text()).toBe(201);
    code = ((await res.json()) as { code: string }).code;
    test.info().annotations.push({ type: "booking", description: `${code} at ${slots[0].start}` });

    await signInAsAdmin(page);
    const booking = (await findBooking(code))!;
    const accept = await page.request.post(`/api/admin/bookings/${booking.id}/accept`, {
      data: { message: "Ова е тест-порака од автоматскиот тест." },
    });
    expect(accept.status(), await accept.text()).toBe(200);
    const accepted = (await findBooking(code))!;
    expect(accepted.status).toBe("accepted");
    expect(accepted.calendar_sync_failed).toBe(false);
  } finally {
    if (code) {
      const booking = await findBooking(code);
      await deleteBookingByCode(code);
      if (booking) expect(await appEventsFor(booking.id, await gigsCalendarId())).toEqual([]);
    }
  }
});
