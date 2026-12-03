import { apiRoute } from "@/server/api";
import { listAutomationRuns } from "@/server/services/automations";

/** GET /api/v1/automation-runs — rule_id, status=executando|ok|erro|retida|pulada, limit (até 200). */
export const GET = apiRoute({ permission: "automations.manage" }, async ({ ctx, req }) => {
  const sp = req.nextUrl.searchParams;
  return { data: await listAutomationRuns(ctx, { rule_id: sp.get("rule_id"), status: sp.get("status"), limit: Number(sp.get("limit")) || undefined }) };
});
