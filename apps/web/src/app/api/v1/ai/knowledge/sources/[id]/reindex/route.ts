import { apiRoute } from "@/server/api";
import { getSource, reindexSource } from "@/server/services/knowledge";

/** POST /api/v1/ai/knowledge/sources/:id/reindex — lê a fonte de novo (página mudou, chave de embedding nova). */
export const POST = apiRoute<{ id: string }>({ permission: "ai.knowledge" }, async ({ ctx, params }) => {
  await reindexSource(ctx, params.id);
  return { data: (await getSource(ctx, params.id)).source, status: 202 };
});
