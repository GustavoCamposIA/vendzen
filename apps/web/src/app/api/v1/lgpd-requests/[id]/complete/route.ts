import { apiRoute } from "@/server/api";
import { completeLgpdRequest, getLgpdRequest } from "@/server/services/lgpd";

/** POST /api/v1/lgpd-requests/:id/complete — { note }: conclui um pedido de correção feito na mão. */
export const POST = apiRoute<{ id: string }>({ permission: "lgpd.manage" }, async ({ ctx, params, body }) => {
  await completeLgpdRequest(ctx, params.id, body);
  return { data: await getLgpdRequest(ctx, params.id) };
});
