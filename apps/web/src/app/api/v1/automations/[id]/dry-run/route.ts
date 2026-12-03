import { z } from "zod";
import { uuidSchema } from "@leadify/core";
import { apiRoute } from "@/server/api";
import { dryRunAutomation, getAutomationRule } from "@/server/services/automations";

const bodySchema = z.object({ contact_id: uuidSchema.nullish(), lead_id: uuidSchema.nullish() });

/** POST /api/v1/automations/:id/dry-run — { contact_id | lead_id }: o que a regra faria, sem fazer nada. */
export const POST = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params, body }) => {
  const target = bodySchema.parse(body ?? {});
  const rule = await getAutomationRule(ctx, params.id);
  const definition = {
    name: rule.name,
    description: rule.description,
    trigger: rule.trigger,
    trigger_params: rule.trigger_params ?? {},
    conditions: rule.conditions ?? { mode: "all", items: [] },
    actions: rule.actions ?? [],
    max_per_contact: rule.max_per_contact,
    window_hours: rule.window_hours,
    channel_session_id: rule.channel_session_id,
  };
  return { data: await dryRunAutomation(ctx, definition, target) };
});
