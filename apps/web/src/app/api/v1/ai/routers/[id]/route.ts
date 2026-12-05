import { apiRoute } from "@/server/api";
import { getRouter, updateRouter } from "@/server/services/routers";

/** GET /api/v1/ai/routers/:id — a triagem, os agentes que fazem parte e os números. */
export const GET = apiRoute<{ id: string }>({ permission: "ai.manage" }, async ({ ctx, params }) => ({ data: await getRouter(ctx, params.id) }));

/** PATCH /api/v1/ai/routers/:id — só os campos enviados (`member_ids` troca a lista inteira). */
export const PATCH = apiRoute<{ id: string }>({ permission: "ai.manage" }, async ({ ctx, params, body }) => {
  await updateRouter(ctx, params.id, body, true);
  return { data: await getRouter(ctx, params.id) };
});
