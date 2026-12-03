import { apiRoute } from "@/server/api";
import { getAutomationRun, retryAutomationRun } from "@/server/services/automations";

/** POST /api/v1/automation-runs/:id/retry — só execução com erro; recomeça do passo que falhou. */
export const POST = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params }) => {
  await retryAutomationRun(ctx, params.id);
  return { data: await getAutomationRun(ctx, params.id), status: 202 };
});
