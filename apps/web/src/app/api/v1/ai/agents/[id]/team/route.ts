import { apiRoute } from "@/server/api";
import { getAgent, setAgentTeam } from "@/server/services/ai";

/**
 * PUT /api/v1/ai/agents/:id/team — { transfer_agent_ids: uuid[] }. Colegas para quem o agente
 * pode passar a conversa (Fase 11a). Grava no rascunho (cria um se a versão mais nova já foi
 * publicada); vale nas conversas depois de publicar.
 */
export const PUT = apiRoute<{ id: string }>({ permission: "ai.manage" }, async ({ ctx, params, body }) => {
  await setAgentTeam(ctx, params.id, body);
  return { data: await getAgent(ctx, params.id) };
});
