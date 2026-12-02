import { apiRoute } from "@/server/api";
import { moveLead } from "@/server/services/leads";

/**
 * POST /api/v1/leads/:id/move — { stage_id, prev_id?, next_id?, lost_reason_id?, lost_reason_note? }.
 * prev/next são os vizinhos na coluna de destino (sem eles, vai para o topo). Etapa de perda exige motivo.
 */
export const POST = apiRoute<{ id: string }>({ permission: "leads.write" }, async ({ ctx, params, body }) => ({
  data: await moveLead(ctx, params.id, body),
}));
