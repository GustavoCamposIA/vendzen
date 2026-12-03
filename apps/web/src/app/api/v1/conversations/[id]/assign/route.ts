import { apiRoute } from "@/server/api";
import { assignConversation, getConversation } from "@/server/services/conversations";

/**
 * POST /api/v1/conversations/:id/assign — { user_id?: uuid|null, sector_id?: uuid|null, reason?: string }.
 * Para uma pessoa (e opcionalmente um setor), só para um setor (vai para a fila dele) ou,
 * sem nenhum dos dois, devolve para a fila. Fica no histórico da conversa com o motivo.
 */
export const POST = apiRoute<{ id: string }>({ permission: "inbox.transfer" }, async ({ ctx, params, body }) => {
  await assignConversation(ctx, params.id, body);
  return { data: await getConversation(ctx, params.id) };
});
