import { apiRoute } from "@/server/api";
import { getAutomationRule, listAutomationRuns } from "@/server/services/automations";

/** GET /api/v1/automations/:id/runs — status, limit (até 200). Igual a /automation-runs?rule_id=. */
export const GET = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params, req }) => {
  await getAutomationRule(ctx, params.id);
  const sp = req.nextUrl.searchParams;
  return { data: await listAutomationRuns(ctx, { rule_id: params.id, status: sp.get("status"), limit: Number(sp.get("limit")) || undefined }) };
});
