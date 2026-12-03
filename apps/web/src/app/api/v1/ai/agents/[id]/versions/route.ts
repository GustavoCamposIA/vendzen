import { apiRoute } from "@/server/api";
import { getAgent, saveDraftVersion } from "@/server/services/ai";

/**
 * POST /api/v1/ai/agents/:id/versions — { system_prompt, model?, effort?, tools?, guardrails?, notes? }.
 * Grava o rascunho (atualiza o rascunho aberto ou cria a próxima versão). Versões publicadas não mudam.
 */
export const POST = apiRoute<{ id: string }>({ permission: "ai.manage", idempotent: true }, async ({ ctx, params, body }) => {
  await saveDraftVersion(ctx, params.id, body);
  return { data: await getAgent(ctx, params.id), status: 201 };
});
