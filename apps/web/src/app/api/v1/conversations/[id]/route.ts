import { apiRoute } from "@/server/api";
import { getConversation, updateConversation } from "@/server/services/conversations";

/** GET /api/v1/conversations/:id — conversa, contato, número, leads e tarefas abertas do contato. */
export const GET = apiRoute<{ id: string }>({ permission: "inbox.read" }, async ({ ctx, params }) => ({
  data: await getConversation(ctx, params.id),
}));

/**
 * PATCH /api/v1/conversations/:id — { status: "open"|"resolved", assignee_user_id: uuid|null,
 * snooze_until: ISO|null, mark_read: true }. Trocar o responsável segue as regras de
 * POST /conversations/:id/assign (sem motivo).
 */
export const PATCH = apiRoute<{ id: string }>({ permission: "inbox.read" }, async ({ ctx, params, body }) => {
  await updateConversation(ctx, params.id, body);
  return { data: await getConversation(ctx, params.id) };
});
