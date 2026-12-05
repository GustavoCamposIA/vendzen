import { apiRoute } from "@/server/api";
import { createRouter, getRouter, listRouters } from "@/server/services/routers";

/** GET /api/v1/ai/routers — triagens da empresa, com o reserva e quantos agentes e números têm (gerente). */
export const GET = apiRoute({ permission: "ai.manage" }, async ({ ctx }) => ({ data: await listRouters(ctx) }));

/**
 * POST /api/v1/ai/routers — { name, member_ids: uuid[] (2–20), fallback_agent_id, model?, instructions?,
 * status? }. Cria a triagem (Fase 11b). Para valer num número, ligue-a pela tela (Números da triagem).
 */
export const POST = apiRoute({ permission: "ai.manage", idempotent: true }, async ({ ctx, body }) => {
  const row = await createRouter(ctx, body);
  return { data: await getRouter(ctx, row.id), status: 201 };
});
