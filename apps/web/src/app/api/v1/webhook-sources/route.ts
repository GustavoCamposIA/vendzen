import { apiRoute } from "@/server/api";
import { createWebhookSource, listWebhookSources } from "@/server/services/capture";

/** GET /api/v1/webhook-sources — fontes de captação (a URL completa não volta: só os 4 últimos caracteres). */
export const GET = apiRoute({ permission: "capture.manage" }, async ({ ctx }) => ({
  data: await listWebhookSources(ctx),
}));

/**
 * POST /api/v1/webhook-sources — { name, kind, template, pipeline_id, stage_id, lead_mode, owner_mode, owner_user_id,
 * owner_pool, tags, legal_basis, consent_text, require_hmac }. A resposta traz `url` (e `hmac_secret`) uma única vez.
 */
export const POST = apiRoute({ permission: "capture.manage", idempotent: true }, async ({ ctx, body }) => ({
  data: await createWebhookSource(ctx, body),
  status: 201,
}));
