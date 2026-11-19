// POST /api/cron/hourly: the hourly job (plan sections 8.3 and 12).
// Authorised by `Authorization: Bearer <CRON_SECRET>`. Called every hour by
// netlify/functions/hourly.mts on the live site, and by `npm run cron:hourly`.
// 200 with the report; 500 with the report when a task failed; 401 for a wrong
// secret; 409 while another run is working; 503 when CRON_SECRET is not set.
import type { NextRequest } from "next/server";
import { handleCronRequest } from "@/lib/cron-api";
import { hourlyJob } from "@/lib/cron-data";

export async function POST(request: NextRequest) {
  const { status, body } = await handleCronRequest(
    { authorization: request.headers.get("authorization") },
    { secret: process.env.CRON_SECRET, getJob: hourlyJob },
  );
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
