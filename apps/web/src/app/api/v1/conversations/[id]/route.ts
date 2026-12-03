import { apiRoute } from "@/server/api";
import { getConversation, updateConversation } from "@/server/services/conversations";

/** GET /api/v1/conversations/:id — conversa, contato, número, leads e tarefas abertas do contato. */
export const GET = apiRoute<{ id: string }>({ permission: "inbox.read" }, async ({ ctx, params }) => ({
  data: await getConversation(ctx, params.id),
}));

/**
 * PATCH /api/v1/conversations/:id — { status: "open"|"resolved", assignee_user_id: uuid|null, mark_read: true }.
 * Atendente só assume (o próprio id) ou solta a dele; atribuir a outra pessoa exige gerente.
 */
export const PATCH = apiRoute<{ id: string }>({ permission: "inbox.read" }, async ({ ctx, params, body }) => {
  await updateConversation(ctx, params.id, body);
  return { data: await getConversation(ctx, params.id) };
});
