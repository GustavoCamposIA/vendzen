import { AppError } from "@leadify/core";
import { apiRoute } from "@/server/api";
import { getBoard } from "@/server/services/pipelines";

/**
 * GET /api/v1/pipelines/:id/board — etapas, leads visíveis e motivos de perda.
 * Filtros: q, owner=me|none|uuid, tag, status=open|won|lost|all. Leads fechados: últimos 90 dias.
 */
export const GET = apiRoute<{ id: string }>({ permission: "leads.read" }, async ({ ctx, req, params }) => {
  const board = await getBoard(ctx, { id: params.id }, Object.fromEntries(req.nextUrl.searchParams));
  if (!board) throw new AppError("not_found", "Funil não encontrado.");
  return { data: board };
});
