import { apiRoute } from "@/server/api";
import { decideLgpdRequest, getLgpdRequest } from "@/server/services/lgpd";

/** POST /api/v1/lgpd-requests/:id/reject — { reason } obrigatório (fica no registro). */
export const POST = apiRoute<{ id: string }>({ permission: "lgpd.manage" }, async ({ ctx, params, body }) => {
  const reason = (body as { reason?: unknown } | null)?.reason;
  await decideLgpdRequest(ctx, params.id, { approve: false, reason: typeof reason === "string" ? reason : undefined });
  return { data: await getLgpdRequest(ctx, params.id) };
});
