import { apiRoute } from "@/server/api";
import { getConversation } from "@/server/services/conversations";
import { returnConversationToAi } from "@/server/services/ai";

/**
 * POST /api/v1/conversations/:id/ai/resume — { agent_id?, reason? }. Devolve a conversa para a IA
 * (o agente do número, se não informar). Só quem está com ela ou um gerente.
 */
export const POST = apiRoute<{ id: string }>({ permission: "conversation.ai_toggle" }, async ({ ctx, params, body }) => {
  await returnConversationToAi(ctx, params.id, body);
  return { data: await getConversation(ctx, params.id) };
});
