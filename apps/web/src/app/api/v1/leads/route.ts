import { apiRoute } from "@/server/api";
import { createLead } from "@/server/services/leads";

/**
 * POST /api/v1/leads — cria um lead. Contato existente (`contact_id`) ou novo
 * (`contact: { name, phone?, email? }`). Sem `stage_id`, entra na primeira etapa aberta.
 * Para listar, use GET /api/v1/pipelines/:id/board.
 */
export const POST = apiRoute({ permission: "leads.write", idempotent: true }, async ({ ctx, body }) => ({
  data: await createLead(ctx, body),
  status: 201,
}));
