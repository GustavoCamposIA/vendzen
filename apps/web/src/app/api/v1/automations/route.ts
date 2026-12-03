import { apiRoute } from "@/server/api";
import { createAutomationRule, getAutomationRule, listAutomationRules } from "@/server/services/automations";

/** GET /api/v1/automations — regras com status e números dos últimos 7 dias. */
export const GET = apiRoute({ permission: "automations.manage" }, async ({ ctx }) => ({
  data: await listAutomationRules(ctx),
}));

/**
 * POST /api/v1/automations — { name, description?, trigger, trigger_params, conditions, actions, max_per_contact, window_hours,
 * channel_session_id? }. Nasce pausada. Com ação "Chamar webhook" a resposta traz `webhook_secret` uma vez.
 */
export const POST = apiRoute({ permission: "automations.manage", idempotent: true }, async ({ ctx, body }) => {
  const r = await createAutomationRule(ctx, body);
  return { data: { ...(await getAutomationRule(ctx, r.id)), webhook_secret: r.webhook_secret }, status: 201 };
});
