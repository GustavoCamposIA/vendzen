import { apiRoute } from "@/server/api";
import { deleteAutomationRule, getAutomationRule, updateAutomationRule } from "@/server/services/automations";

/** GET /api/v1/automations/:id */
export const GET = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params }) => ({
  data: await getAutomationRule(ctx, params.id),
}));

/** PATCH /api/v1/automations/:id — atualização parcial; o status não muda (use /activate e /pause). Fica na auditoria. */
export const PATCH = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params, body }) => {
  const r = await updateAutomationRule(ctx, params.id, body);
  return { data: { ...(await getAutomationRule(ctx, params.id)), webhook_secret: r.webhook_secret } };
});

/** DELETE /api/v1/automations/:id — apaga a regra e o histórico de execuções. */
export const DELETE = apiRoute<{ id: string }>({ permission: "automations.manage" }, async ({ ctx, params }) => {
  await deleteAutomationRule(ctx, params.id);
  return { data: { id: params.id, deleted: true } };
});
