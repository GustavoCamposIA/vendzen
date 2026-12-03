import { apiRoute } from "@/server/api";
import { getLgpdRequest } from "@/server/services/lgpd";

/** GET /api/v1/lgpd-requests/:id — a solicitação, com o recibo (`result`) quando concluída. */
export const GET = apiRoute<{ id: string }>({ permission: "lgpd.manage" }, async ({ ctx, params }) => ({
  data: await getLgpdRequest(ctx, params.id),
}));
