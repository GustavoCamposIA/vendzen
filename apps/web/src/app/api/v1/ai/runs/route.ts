import { apiRoute } from "@/server/api";
import { listRuns } from "@/server/services/ai";

/** GET /api/v1/ai/runs — execuções do agente (agent_id, status, is_test, limit, cursor), mais novas primeiro. */
export const GET = apiRoute({ permission: "ai.runs.view" }, async ({ ctx, req }) => {
  const { items, nextCursor } = await listRuns(ctx, Object.fromEntries(req.nextUrl.searchParams));
  return { data: items, meta: { nextCursor } };
});
