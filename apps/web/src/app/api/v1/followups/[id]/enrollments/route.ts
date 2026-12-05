import { apiRoute } from "@/server/api";
import { startFollowup } from "@/server/services/followups";

/**
 * POST /api/v1/followups/:id/enrollments — { conversation_id }. Inicia um fluxo manual ativo na
 * conversa (quem chama precisa ver a conversa). 409 se o contato não pode entrar (já está em um
 * follow-up, nunca escreveu, STOP, fluxo pausado, 30 dias desde o último).
 */
export const POST = apiRoute<{ id: string }>({ permission: "followups.enroll", idempotent: true }, async ({ ctx, params, body }) => {
  const r = await startFollowup(ctx, params.id, body);
  return { data: { id: r.id, flow_id: params.id, status: "ativo" }, status: 201 };
});
