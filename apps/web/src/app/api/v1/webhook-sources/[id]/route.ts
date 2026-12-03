import { apiRoute } from "@/server/api";
import { deleteWebhookSource, getWebhookSource, updateWebhookSource } from "@/server/services/capture";

/** GET /api/v1/webhook-sources/:id */
export const GET = apiRoute<{ id: string }>({ permission: "capture.manage" }, async ({ ctx, params }) => ({
  data: await getWebhookSource(ctx, params.id),
}));

/** PATCH /api/v1/webhook-sources/:id — atualização parcial (inclui `mapping` e `active`). Ligar `require_hmac` devolve `hmac_secret` uma vez. */
export const PATCH = apiRoute<{ id: string }>({ permission: "capture.manage" }, async ({ ctx, params, body }) => {
  const r = await updateWebhookSource(ctx, params.id, body);
  return { data: { ...(await getWebhookSource(ctx, params.id)), hmac_secret: r.hmac_secret } };
});

/** DELETE /api/v1/webhook-sources/:id — a URL para de funcionar; contatos e leads criados ficam. */
export const DELETE = apiRoute<{ id: string }>({ permission: "capture.manage" }, async ({ ctx, params }) => {
  await deleteWebhookSource(ctx, params.id);
  return { data: { id: params.id, deleted: true } };
});
