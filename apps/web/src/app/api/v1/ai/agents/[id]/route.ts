import { apiRoute } from "@/server/api";
import { getAgent, updateAgent } from "@/server/services/ai";

/** GET /api/v1/ai/agents/:id — agente, versões (instruções, modelo, ferramentas, guardrails) e números. */
export const GET = apiRoute<{ id: string }>({ permission: "ai.manage" }, async ({ ctx, params }) => ({
  data: await getAgent(ctx, params.id),
}));

/**
 * PATCH /api/v1/ai/agents/:id — { name?, description?, status?: "active"|"paused"|"archived",
 * handoff_sector_id?, silence_hours?, debounce_seconds?, max_replies_per_hour? }. As instruções
 * mudam por versão (POST /versions).
 */
export const PATCH = apiRoute<{ id: string }>({ permission: "ai.manage" }, async ({ ctx, params, body }) => {
  await updateAgent(ctx, params.id, body);
  return { data: await getAgent(ctx, params.id) };
});
