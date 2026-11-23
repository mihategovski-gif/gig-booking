// PUT /api/admin/blocks/[id] (edit) and DELETE /api/admin/blocks/[id], plan
// sections 8.2 and 20. Admin session required.
import type { NextRequest } from "next/server";
import { handleDeleteBlock, handleSaveBlock } from "@/lib/admin-api";
import { blockService } from "@/lib/admin-data";
import { adminRoute, jsonResponse, readJson } from "@/lib/admin-session";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = adminRoute(async (request: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  try {
    const { status, body } = await handleSaveBlock(id, await readJson(request), blockService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin edit block: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});

export const DELETE = adminRoute(async (_request: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  try {
    const { status, body } = await handleDeleteBlock(id, blockService());
    return jsonResponse(body, status);
  } catch (error) {
    console.error(`admin delete block: failed (${error instanceof Error ? error.message : "unknown error"})`);
    return jsonResponse({ error: "server_error" }, 500);
  }
});
