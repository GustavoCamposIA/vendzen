import { apiRoute } from "@/server/api";
import { createQuickReply, listQuickReplies } from "@/server/services/quick-replies";

/** GET /api/v1/quick-replies — respostas rápidas visíveis (da organização e do seu setor). */
export const GET = apiRoute({ permission: "inbox.read" }, async ({ ctx }) => ({ data: await listQuickReplies(ctx) }));

/** POST /api/v1/quick-replies — { shortcut, title, body, sector_id? } (gerente). */
export const POST = apiRoute({ permission: "quick_replies.manage", idempotent: true }, async ({ ctx, body }) => ({
  data: await createQuickReply(ctx, body),
  status: 201,
}));
