import { apiRoute } from "@/server/api";
import { listCaptures } from "@/server/services/capture";

/** GET /api/v1/webhook-captures — source_id, status=recebido|processado|ignorado|erro, limit (até 200). */
export const GET = apiRoute({ permission: "capture.manage" }, async ({ ctx, req }) => {
  const sp = req.nextUrl.searchParams;
  return { data: await listCaptures(ctx, { source_id: sp.get("source_id"), status: sp.get("status"), limit: Number(sp.get("limit")) || undefined }) };
});
