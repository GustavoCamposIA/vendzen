import { apiRoute } from "@/server/api";
import { decideLgpdRequest, getLgpdRequest } from "@/server/services/lgpd";

/** POST /api/v1/lgpd-requests/:id/approve — aprova exportar/apagar; o worker executa (202). */
export const POST = apiRoute<{ id: string }>({ permission: "lgpd.manage" }, async ({ ctx, params }) => {
  await decideLgpdRequest(ctx, params.id, { approve: true });
  return { data: await getLgpdRequest(ctx, params.id), status: 202 };
});
