import { apiRoute } from "@/server/api";
import { createApiToken, listApiTokens } from "@/server/services/api-tokens";

/** GET /api/v1/api-tokens — admin. Nunca devolve o segredo. */
export const GET = apiRoute({ permission: "api_tokens.manage" }, async ({ ctx }) => ({
  data: await listApiTokens(ctx),
}));

/** POST /api/v1/api-tokens — admin. O campo `token` aparece só nesta resposta. */
export const POST = apiRoute({ permission: "api_tokens.manage", idempotent: true }, async ({ ctx, body }) => ({
  data: await createApiToken(ctx, body),
  status: 201,
}));
