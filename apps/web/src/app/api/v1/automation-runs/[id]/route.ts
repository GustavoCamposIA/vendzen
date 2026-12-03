import { apiRoute } from "@/server/api";
import { getAutomationRun } from "@/server/services/automations";

/** GET /api/v1/automation-runs/:id — execução com os passos. */
export const GET = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params }) => ({
  data: await getAutomationRun(ctx, params.id),
}));
