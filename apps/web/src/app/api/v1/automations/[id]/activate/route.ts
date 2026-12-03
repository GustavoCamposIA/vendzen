import { apiRoute } from "@/server/api";
import { getAutomationRule, setAutomationStatus } from "@/server/services/automations";

/** POST /api/v1/automations/:id/activate — registra quem revisou e quando. */
export const POST = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params }) => {
  await setAutomationStatus(ctx, params.id, "ativa");
  return { data: await getAutomationRule(ctx, params.id) };
});
