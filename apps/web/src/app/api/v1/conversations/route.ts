import { apiRoute } from "@/server/api";
import { listConversations } from "@/server/services/conversations";

/**
 * GET /api/v1/conversations — scope=mine|unassigned|all, status=open|resolved|all, unread, followup,
 * channel_session_id, q, limit, cursor. A visibilidade é a da carteira (ADR 0009).
 */
export const GET = apiRoute({ permission: "inbox.read" }, async ({ ctx, req }) => {
  const { items, next_cursor } = await listConversations(ctx, Object.fromEntries(req.nextUrl.searchParams));
  // sort_at é detalhe interno do cursor.
  const data = items.map((c) => {
    const { sort_at, ...rest } = c;
    void sort_at;
    return rest;
  });
  return { data, meta: { nextCursor: next_cursor } };
});
