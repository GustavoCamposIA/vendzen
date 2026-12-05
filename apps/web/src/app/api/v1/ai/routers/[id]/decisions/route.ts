import { apiRoute } from "@/server/api";
import { listRouterDecisions } from "@/server/services/routers";

/** GET /api/v1/ai/routers/:id/decisions?limit= — decisões recentes da triagem (só o primeiro nome do contato). */
export const GET = apiRoute<{ id: string }>({ permission: "ai.runs.view" }, async ({ ctx, req, params }) => ({
  data: await listRouterDecisions(ctx, params.id, Object.fromEntries(req.nextUrl.searchParams)),
}));
