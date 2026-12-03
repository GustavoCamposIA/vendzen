import { apiRoute } from "@/server/api";
import { searchSources } from "@/server/services/knowledge";

/**
 * POST /api/v1/ai/knowledge/search — { query, source_ids?, limit? (1–20, padrão 5) }. Os trechos que o
 * agente receberia: busca por significado (com chave da OpenAI) e por palavras, fundidas. `mode`
 * diz qual valeu. Conta no orçamento de IA quando usa embedding.
 */
export const POST = apiRoute({ permission: "ai.knowledge" }, async ({ ctx, body }) => {
  const r = await searchSources(ctx, body);
  return {
    data: r.hits.map((h) => ({ chunk_id: h.chunkId, source_id: h.sourceId, source_title: h.sourceTitle, content: h.content, score: h.score })),
    meta: { mode: r.mode, note: r.note },
  };
});
