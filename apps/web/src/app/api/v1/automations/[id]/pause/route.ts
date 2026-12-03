import { apiRoute } from "@/server/api";
import { getAutomationRule, setAutomationStatus } from "@/server/services/automations";

/** POST /api/v1/automations/:id/pause — execuções aguardando param no próximo passo. */
export const POST = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params }) => {
  await setAutomationStatus(ctx, params.id, "pausada");
  return { data: await getAutomationRule(ctx, params.id) };
});
