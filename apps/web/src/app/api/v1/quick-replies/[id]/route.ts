import { apiRoute } from "@/server/api";
import { deleteQuickReply, updateQuickReply } from "@/server/services/quick-replies";

/** PATCH /api/v1/quick-replies/:id — campos parciais (gerente). */
export const PATCH = apiRoute<{ id: string }>({ permission: "quick_replies.manage" }, async ({ ctx, params, body }) => ({
  data: await updateQuickReply(ctx, params.id, body),
}));

/** DELETE /api/v1/quick-replies/:id (gerente). */
export const DELETE = apiRoute<{ id: string }>({ permission: "quick_replies.manage" }, async ({ ctx, params }) => {
  await deleteQuickReply(ctx, params.id);
  return { data: { deleted: true } };
});
