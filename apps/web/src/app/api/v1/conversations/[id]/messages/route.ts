import { apiRoute } from "@/server/api";
import { listMessages, sendMessage } from "@/server/services/conversations";

/** GET /api/v1/conversations/:id/messages — mais recentes primeiro na paginação (before, limit); itens em ordem cronológica. */
export const GET = apiRoute<{ id: string }>({ permission: "inbox.read" }, async ({ ctx, params, req }) => {
  const { items, before_cursor } = await listMessages(ctx, params.id, Object.fromEntries(req.nextUrl.searchParams));
  return { data: items, meta: { beforeCursor: before_cursor } };
});

/**
 * POST /api/v1/conversations/:id/messages — { body, reply_to_id? }. Entra na fila (status "queued")
 * e o worker envia; acompanhe o status pelo GET. Honra Idempotency-Key.
 */
export const POST = apiRoute<{ id: string }>({ permission: "inbox.reply", idempotent: true }, async ({ ctx, params, body }) => ({
  data: await sendMessage(ctx, params.id, body),
  status: 202,
}));
