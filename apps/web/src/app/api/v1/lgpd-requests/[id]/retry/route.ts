import { apiRoute } from "@/server/api";
import { getLgpdRequest, retryLgpdRequest } from "@/server/services/lgpd";

/** POST /api/v1/lgpd-requests/:id/retry — executa de novo uma solicitação que terminou em erro (202). */
export const POST = apiRoute<{ id: string }>({ permission: "lgpd.manage" }, async ({ ctx, params }) => {
  await retryLgpdRequest(ctx, params.id);
  return { data: await getLgpdRequest(ctx, params.id), status: 202 };
});
