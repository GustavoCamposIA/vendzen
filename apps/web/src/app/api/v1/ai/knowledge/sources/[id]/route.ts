import { apiRoute } from "@/server/api";
import { deleteSource, getSource, updateSource } from "@/server/services/knowledge";

/** GET /api/v1/ai/knowledge/sources/:id — fonte, perguntas da FAQ, primeiros trechos e agentes que a usam. */
export const GET = apiRoute<{ id: string }>({ permission: "ai.knowledge" }, async ({ ctx, params }) => ({
  data: await getSource(ctx, params.id),
}));

/**
 * PATCH /api/v1/ai/knowledge/sources/:id — { title?, body? (texto), url? (página), items? (FAQ: a
 * lista inteira, substitui a anterior) }. Conteúdo novo volta a indexar.
 */
export const PATCH = apiRoute<{ id: string }>({ permission: "ai.knowledge" }, async ({ ctx, params, body }) => {
  await updateSource(ctx, params.id, body);
  return { data: await getSource(ctx, params.id) };
});

/** DELETE /api/v1/ai/knowledge/sources/:id — apaga a fonte e os trechos (os agentes deixam de consultá-la). */
export const DELETE = apiRoute<{ id: string }>({ permission: "ai.knowledge" }, async ({ ctx, params }) => {
  await deleteSource(ctx, params.id);
  return { data: { deleted: true } };
});
