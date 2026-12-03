import { apiRoute } from "@/server/api";
import { createSource, getSource, listSources } from "@/server/services/knowledge";

/** GET /api/v1/ai/knowledge/sources — fontes da base de conhecimento, com situação e nº de trechos (gerente). */
export const GET = apiRoute({ permission: "ai.knowledge" }, async ({ ctx }) => ({ data: await listSources(ctx) }));

/**
 * POST /api/v1/ai/knowledge/sources — { kind: "texto", title, body } | { kind: "url", title, url } |
 * { kind: "faq", title, items?: [{ question, answer }] }. A fonte é indexada logo depois
 * (status pendente → pronta). Arquivos (PDF, .docx) só pela tela.
 */
export const POST = apiRoute({ permission: "ai.knowledge", idempotent: true }, async ({ ctx, body }) => {
  const row = await createSource(ctx, body);
  return { data: await getSource(ctx, row.id), status: 201 };
});
