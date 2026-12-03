import { apiRoute } from "@/server/api";
import { getWebhookSource, listCaptures } from "@/server/services/capture";

/** GET /api/v1/webhook-sources/:id/captures — status, limit (até 200). Igual a /webhook-captures?source_id=. */
export const GET = apiRoute<{ id: string }>({ permission: "capture.manage" }, async ({ ctx, params, req }) => {
  await getWebhookSource(ctx, params.id);
  const sp = req.nextUrl.searchParams;
  return { data: await listCaptures(ctx, { source_id: params.id, status: sp.get("status"), limit: Number(sp.get("limit")) || undefined }) };
});
