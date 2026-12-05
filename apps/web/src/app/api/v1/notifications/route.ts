import { apiRoute } from "@/server/api";
import { listNotifications } from "@/server/services/notifications";

/**
 * GET /api/v1/notifications?unread=true&kind=conversa&limit=20&before=ISO — os avisos de quem chama
 * (com token, os do usuário dono do token), do mais novo para o mais antigo. `meta.unread` = não lidos.
 */
export const GET = apiRoute({}, async ({ ctx, req }) => {
  const r = await listNotifications(ctx, Object.fromEntries(req.nextUrl.searchParams));
  return { data: r.items, meta: { unread: r.unread, has_more: r.hasMore } };
});
