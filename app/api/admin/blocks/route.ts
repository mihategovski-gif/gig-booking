// GET /api/admin/blocks (current and upcoming blocked periods) and
// POST /api/admin/blocks (add one), plan sections 8.2 and 20. Admin session
// required. Blocks are never written to Google Calendar.
import { handleListBlocks, handleSaveBlock } from "@/lib/admin-api";
import { blockService } from "@/lib/admin-data";
import { adminRoute, jsonResponse, readJson } from "@/lib/admin-session";

export const GET = adminRoute(async () => {
  try {
    const { status, body } = await handleListBlocks(blockService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin blocks: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});

export const POST = adminRoute(async (request) => {
  try {
    const { status, body } = await handleSaveBlock(null, await readJson(request), blockService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin add block: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
