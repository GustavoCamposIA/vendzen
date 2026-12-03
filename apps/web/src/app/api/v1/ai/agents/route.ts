import { apiRoute } from "@/server/api";
import { createAgent, getAgent, listAgents } from "@/server/services/ai";

/** GET /api/v1/ai/agents — agentes de IA com a versão no ar, o modelo e quantos números atendem (gerente). */
export const GET = apiRoute({ permission: "ai.manage" }, async ({ ctx }) => ({ data: await listAgents(ctx) }));

/**
 * POST /api/v1/ai/agents — { name, description?, handoff_sector_id?, silence_hours?, debounce_seconds?,
 * max_replies_per_hour?, system_prompt, model?, effort?, tools?, guardrails? }. Cria o agente com a
 * versão 1 em rascunho: ele só responde no WhatsApp depois de publicar e ligar a um número.
 */
export const POST = apiRoute({ permission: "ai.manage", idempotent: true }, async ({ ctx, body }) => {
  const row = await createAgent(ctx, body);
  return { data: await getAgent(ctx, row.id), status: 201 };
});
