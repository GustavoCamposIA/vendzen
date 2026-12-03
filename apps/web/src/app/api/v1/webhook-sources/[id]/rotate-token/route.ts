import { apiRoute } from "@/server/api";
import { rotateWebhookSourceToken } from "@/server/services/capture";

/** POST /api/v1/webhook-sources/:id/rotate-token — nova URL (a anterior para na hora). Mostrada uma vez. */
export const POST = apiRoute<{ id: string }>({ permission: "capture.manage" }, async ({ ctx, params }) => {
  const r = await rotateWebhookSourceToken(ctx, params.id);
  return { data: { id: params.id, url: r.url, form_html: r.form_html } };
});
