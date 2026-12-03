import { apiRoute } from "@/server/api";
import { getConversation } from "@/server/services/conversations";
import { takeOverConversation } from "@/server/services/ai";

/** POST /api/v1/conversations/:id/ai/take-over — { reason? }. Tira a conversa da IA e passa para quem chamou. */
export const POST = apiRoute<{ id: string }>({ permission: "conversation.ai_toggle" }, async ({ ctx, params, body }) => {
  await takeOverConversation(ctx, params.id, body);
  return { data: await getConversation(ctx, params.id) };
});
